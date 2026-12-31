// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Vm} from "forge-std/Vm.sol";

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../src/OpenVault.sol";
import {IOpenVault} from "../src/interfaces/IOpenVault.sol";
import {TradingMode, VaultParams} from "../src/types/VaultTypes.sol";
import {VaultTestBase} from "./utils/VaultTestBase.sol";

contract OpenVaultTest is VaultTestBase {
    OpenVault internal vault;

    function setUp() public override {
        super.setUp();
        vault = _createVault(TradingMode.Agent);
    }

    /*//////////////////////////////////////////////////////////////
                                Deposits
    //////////////////////////////////////////////////////////////*/

    function test_deposit_atLiveSharePrice() public {
        uint256 price = vault.sharePrice();
        assertEq(price, (SEED - 1e6) * 1e30 / vault.totalSupply(), "NAV 999 over 1000 shares");

        uint256 shares = _deposit(vault, alice, 1000e6);
        assertEq(shares, 1000e6 * 1e30 / price);
        assertEq(vault.balanceOf(alice), shares);
        assertEq(vault.netAssets(), int256(SEED - 1e6 + 1000e6));
    }

    function test_deposit_entryFeeStaysInVault() public {
        VaultParams memory params = _params(TradingMode.Agent);
        params.entryFeeBps = 50;
        OpenVault feeVault = _createVault(params);
        uint256 price = feeVault.sharePrice();
        (uint256 supply, uint256 nav) = (feeVault.totalSupply(), uint256(feeVault.netAssets()));

        uint256 shares = _deposit(feeVault, alice, 1000e6);
        // Priced as if the 5 USDC fee were already in the vault, so all of it goes to those already in.
        assertEq(shares, 995e6 * supply / (nav + 5e6), "0.5% entry fee");
        assertEq(feeVault.netAssets(), int256(SEED - 1e6 + 1000e6), "full deposit in NAV");
        assertGt(feeVault.sharePrice(), price, "fee raises the price for existing holders");
    }

    function test_deposit_mintsAtTheLivePriceAtOnce() public {
        _setPerpBalance(vault, uint64(999e6 + 200e6)); // the vault gained 200
        uint256 price = vault.sharePrice();
        (uint256 supply, uint256 nav) = (vault.totalSupply(), uint256(vault.netAssets()));
        vm.prank(alice);
        uint256 shares = vault.deposit(1000e6, type(uint256).max);
        assertEq(shares, 1000e6 * supply / nav);
        assertEq(vault.balanceOf(alice), shares, "minted in the deposit itself");
        assertApproxEqAbs(vault.sharePrice(), price, 1, "existing holders keep their price");
    }

    function test_deposit_goesToCoreCountedInFlight() public {
        uint256 price = vault.sharePrice();
        vm.prank(bob);
        vault.deposit(100e6, type(uint256).max);
        vm.prank(alice);
        vault.deposit(100e6, type(uint256).max);
        // One send to HyperCore per credit window: the first deposit went, the second stays on HyperEVM until a
        // later deposit or `deployToCore`; the NAV counts both.
        assertEq(vault.pendingToCore(), 100e6, "the first deposit sent to the perp account this block");
        assertEq(usdc.balanceOf(address(vault)), 100e6, "the second stays on HyperEVM for now");
        assertApproxEqAbs(vault.sharePrice(), price, 1, "the USDC on its way still counts");
        _nextBlocks(1);
        assertApproxEqAbs(vault.sharePrice(), price, 1, "credited on HyperCore from the next block");
        _nextBlocks(_creditBlocks());
        vm.prank(leader);
        vault.deployToCore();
        assertEq(vault.pendingToCore(), 100e6, "the rest goes with the next send");
        assertEq(usdc.balanceOf(address(vault)), 0);
    }

    /// @dev A deposit's USDC first pays withdrawals waiting for theirs. The rest stays on HyperEVM while the USDC the
    ///      withdrawal asked from HyperCore may still be landing, and becomes margin with a later deposit.
    function test_deposit_paysWaitingWithdrawalsFirst() public {
        uint256 shares = _deposit(vault, alice, 1000e6);
        uint256 id = _requestWithdrawal(vault, alice, shares / 10);
        assertFalse(_paid(vault, id));
        vm.prank(bob);
        vault.deposit(500e6, type(uint256).max);
        assertTrue(_paid(vault, id));
        assertEq(vault.pendingToCore(), 0, "USDC just left HyperCore: nothing goes in");
        uint256 idle = vault.idleAssets();
        assertGe(idle, 500e6 - _paidAssets(vault, id), "the rest waits on HyperEVM");

        _nextBlocks(_creditBlocks());
        vm.prank(bob);
        vault.deposit(100e6, type(uint256).max);
        assertGe(vault.pendingToCore(), idle + 100e6 - 1e6, "then it becomes margin");
    }

    function test_deposit_refusedIfTheVaultHasNothingLeft() public {
        _setPerpBalance(vault, 0); // the vault lost everything
        vm.prank(alice);
        vm.expectRevert(IOpenVault.VaultInsolvent.selector);
        vault.deposit(500e6, type(uint256).max);
    }

    function test_deposit_unreadableCoreRevertsInsteadOfZero() public {
        vm.mockCallRevert(
            HLConstants.ACCOUNT_MARGIN_SUMMARY_PRECOMPILE_ADDRESS,
            abi.encode(HLConstants.DEFAULT_PERP_DEX, address(vault)),
            ""
        );
        vm.prank(alice);
        vm.expectRevert(PrecompileLib.PrecompileLib__AccountMarginSummaryPrecompileFailed.selector);
        vault.deposit(100e6, type(uint256).max);
    }

    /*//////////////////////////////////////////////////////////////
                               Withdrawals
    //////////////////////////////////////////////////////////////*/

    function test_withdraw_paidAtOnceWhenUsdcIsOnEvm() public {
        uint256 shares = _deposit(vault, alice, 1000e6);
        _keepOnEvm(vault, 1000e6);
        uint256 before = usdc.balanceOf(alice);

        uint256 id = _requestWithdrawal(vault, alice, shares);

        assertTrue(_paid(vault, id));
        assertApproxEqAbs(_paidAssets(vault, id), 1000e6, 1, "flat NAV returns the deposit");
        assertEq(usdc.balanceOf(alice) - before, _paidAssets(vault, id));
        assertEq(vault.lockedShares(), 0);
    }

    /// @dev Paid at fulfilment: the shares wait locked, in the supply, and are paid at the exit price of the call that
    ///      pays them; a rise meanwhile is theirs as any holder's (and a fall too).
    function test_withdraw_paidAtThePriceOfTheMomentItIsPaid() public {
        uint256 shares = _deposit(vault, alice, 1000e6);
        _setPerpBalance(vault, uint64(PrecompileLib.accountMarginSummary(0, address(vault)).accountValue) - 400e6);
        uint256 price = vault.sharePrice();
        uint256 supply = vault.totalSupply();
        uint256 id = _requestWithdrawal(vault, alice, shares);
        assertEq(_paidAssets(vault, id), 0, "nothing paid: the USDC is on HyperCore");
        assertEq(vault.balanceOf(alice), shares, "the shares stay with her, locked");
        assertEq(vault.locked(alice), shares);
        assertEq(vault.totalSupply(), supply, "and in the supply");
        // A rise meanwhile is paid: the shares are worth more when the USDC arrives.
        _setPerpBalance(vault, uint64(PrecompileLib.accountMarginSummary(0, address(vault)).accountValue) + 300e6);
        _settle(vault);
        uint256 after_ = vault.sharePrice();
        // (The USDC asked at the request was sized at the lower price: the second call brings the rest.)
        assertTrue(_processUntilPaid(vault, id, new uint32[](0), 3));
        assertGt(after_, price, "the price rose");
        assertApproxEqAbs(_paidAssets(vault, id), shares * after_ / 1e30, 2, "paid at the price when paid");
        assertEq(vault.balanceOf(alice), 0, "burned as paid");
    }

    /// @dev Rule changed 2026-12-25 (owner decision, no unclosed allowance): this test used to assert that a small
    ///      withdrawal left the positions alone and paid no fee. Now every withdrawal closes its share and pays for it.
    function test_withdraw_smallOneClosesItsShareAndPaysTheFee() public {
        _deposit(vault, alice, 1000e6);
        _openHypeLong(vault, 20e8);
        uint256 shares = vault.balanceOf(alice) / 20; // ~2.5% of the NAV: a 12.5 USD slice of the 500 USD long
        uint256 supply = vault.totalSupply();
        uint256 price = vault.sharePrice();
        uint32[] memory hype = new uint32[](1);
        hype[0] = HYPE_PERP;

        vm.prank(alice);
        uint256 id = vault.withdraw(shares, 0, hype);
        _nextBlocks(2);
        // The round (sent when the queue is short) takes the shortfall over what closing everything would free: at
        // most her share of the position.
        int64 left = PrecompileLib.position(address(vault), HYPE_PERP).szi;
        assertLe(left, 2000, "nothing opened");
        assertGe(left, 2000 - int64(int256(2000 * shares / supply)), "no more than its share of the position sold");
        assertTrue(_processUntilPaid(vault, id, hype, 3), "paid");
        // The closing charge: its band, the taker fee and the close fee on its share of the 500 USD position, off
        // the exit price it was paid at (the fill's own fee moves the price a little meanwhile).
        uint256 fee = 500e6 * shares / supply * (CLOSE_BPS + 5 + 10) / 10_000;
        assertApproxEqRel(_paidAssets(vault, id), shares * price / 1e30 - fee, 2e15, "share of NAV less the charge");
    }

    function test_withdraw_largeOneClosesItsShareAndPaysTheWorstCaseOnce() public {
        hyperCore.registerPerpAssetInfo(
            0,
            PrecompileLib.PerpAssetInfo({
                coin: "BTC", marginTableId: 1, szDecimals: 5, maxLeverage: 40, onlyIsolated: false
            })
        );
        uint256 shares = _deposit(vault, alice, 1000e6);
        _openHypeLong(vault, 80e8);
        _openLong(vault, 0, 900_000, 91_000e8, 5_000_000); // 0.05 BTC at 90,000
        int64 hypeBefore = PrecompileLib.position(address(vault), HYPE_PERP).szi;
        int64 btcBefore = PrecompileLib.position(address(vault), 0).szi;
        uint256 supply = vault.totalSupply();
        uint256 price = vault.sharePrice();

        // A market listed twice is refused (sorted, so none is closed twice).
        uint32[] memory twice = new uint32[](2);
        twice[1] = HYPE_PERP;
        twice[0] = HYPE_PERP;
        vm.prank(alice);
        vm.expectRevert(IOpenVault.MarketsNotSorted.selector);
        vault.withdraw(shares, 0, twice);
        uint32[] memory both = new uint32[](2);
        both[0] = 0;
        both[1] = HYPE_PERP;
        uint256 id = _requestWithdrawal(vault, alice, shares, both);
        // The closing charge on her share of both positions (2,000 + 4,500 USD), once, off the exit price when paid.
        uint256 want = shares * price / 1e30 - 6500e6 * shares / supply * (CLOSE_BPS + 5 + 10) / 10_000;
        _nextBlocks(2);
        {
            uint256 hypeCut = uint256(int256(hypeBefore - PrecompileLib.position(address(vault), HYPE_PERP).szi));
            uint256 btcCut = uint256(int256(btcBefore - PrecompileLib.position(address(vault), 0).szi));
            assertGt(hypeCut, 0, "HYPE cut by the round");
            assertLe(hypeCut, uint256(int256(hypeBefore)) * shares / supply, "no more than Alice's share of HYPE");
            assertLe(btcCut, uint256(int256(btcBefore)) * shares / supply, "no more than Alice's share of BTC");
        }
        assertTrue(_processUntilPaid(vault, id, both, 6));
        uint256 paid = _paidAssets(vault, id);
        assertApproxEqRel(paid, want, 15e15, "band + taker + close fee, off the exit price");
        vm.prank(keeper);
        vault.processWithdrawal(id, both);
        assertEq(_paidAssets(vault, id), paid, "calling it again and again never charges more");
    }

    function test_withdraw_paidInRequestOrder() public {
        uint256 aliceShares = _deposit(vault, alice, 1000e6);
        uint256 bobShares = _deposit(vault, bob, 1000e6);
        uint256 first = _requestWithdrawal(vault, alice, aliceShares / 10);
        uint256 second = _requestWithdrawal(vault, bob, bobShares / 20);
        _settle(vault);
        // Their USDC did not reach HyperEVM in time (say the leader used the margin meanwhile).
        deal(address(usdc), address(vault), 0);
        vault.processWithdrawal(second, new uint32[](0)); // settles both in order
        assertTrue(_settled(vault, first) && _settled(vault, second));
        assertFalse(_paid(vault, first), "its USDC is not on HyperEVM");
        // Only enough for the second is on HyperEVM: it goes to the first (in part), the second gets nothing.
        _nextBlocks(2);
        uint256 needSecond = vault.queueNeed() * (bobShares / 20) / vault.lockedShares();
        deal(address(usdc), address(vault), needSecond);
        vault.processWithdrawal(second, new uint32[](0));
        assertFalse(_paid(vault, second), "waits for the first");
        assertFalse(_paid(vault, first), "paid in part: what the cash covered");
        assertGt(vault.withdrawal(first).paidShares, 0);
        assertEq(vault.withdrawal(second).paidShares, 0);
        deal(address(usdc), address(vault), 3000e6);
        vault.processWithdrawal(second, new uint32[](0));
        assertTrue(_paid(vault, first) && _paid(vault, second));
    }

    function test_withdraw_belowMinimumRejectedUnlessFullExit() public {
        uint256 shares = _deposit(vault, alice, 100e6);
        uint256 minimum = factory.tunables().minWithdrawal;
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.BelowMinimum.selector, minimum));
        vault.withdraw(shares / 20, 0, new uint32[](0));

        _withdraw(vault, alice, shares);
        assertEq(vault.balanceOf(alice), 0);
    }

    /*//////////////////////////////////////////////////////////////
                           Fees and checkpoints
    //////////////////////////////////////////////////////////////*/

    /// @dev Raises the vault's NAV by `bps` of what it is now (profit on HyperCore).
    function _gain(uint256 bps) internal {
        uint64 perp = hyperCore.readPerpBalance(address(vault), 0);
        _setPerpBalance(vault, perp + uint64(uint256(vault.netAssets()) * bps / 10_000));
    }

    /// @dev As on Hyperliquid's vaults: the fee is the depositor's own, taken when they withdraw, from their gain.
    function test_performanceFee_takenAtWithdrawalFromTheDepositorsGain() public {
        uint256 shares = _deposit(vault, alice, 1000e6);
        uint256 entry = vault.entryPrice(alice);
        assertEq(entry, 1000e6 * uint256(1e30) / shares, "the price alice paid");
        _gain(5000); // +50%
        uint256 supply = vault.totalSupply();
        vault.checkpoint();
        assertEq(vault.totalSupply(), supply, "nothing is minted while alice stays");

        uint256 price = vault.sharePrice();
        uint256 fee = shares * ((price - entry) * 2000) / (price * 10_000);
        (uint256 leaderBefore, uint256 routerBefore) = (vault.balanceOf(leader), vault.balanceOf(address(feeRouter)));
        uint256 id = _withdraw(vault, alice, shares);

        uint256 platform = fee * PLATFORM_FEE_SHARE_BPS / 10_000;
        assertEq(vault.balanceOf(address(feeRouter)) - routerBefore, platform, "platform cut");
        assertEq(vault.balanceOf(leader) - leaderBefore, fee - platform, "leader cut");
        assertEq(vault.withdrawal(id).paidShares, shares, "all of hers paid");
        assertEq(vault.totalSupply(), supply - (shares - fee), "the rest is burned");
        // 1000 in, worth about 1500: she gets about 1500 - 20% of 500 = 1400.
        assertApproxEqRel(_paidAssets(vault, id), 1400e6, 1e15, "her gain minus 20% of it");
        assertApproxEqAbs(vault.sharePrice(), price, 1, "the others' price does not move");
    }

    function test_performanceFee_noneWithoutGain() public {
        _gain(5000);
        // Bob buys in after the gain: no gain of his own, no fee.
        uint256 shares = _deposit(vault, bob, 1000e6);
        uint256 router = vault.balanceOf(address(feeRouter));
        _withdraw(vault, bob, shares / 2);
        assertEq(vault.balanceOf(address(feeRouter)), router);

        // A loss and a recovery to below his entry: still none.
        uint64 perp = hyperCore.readPerpBalance(address(vault), 0);
        _setPerpBalance(vault, perp * 8 / 10);
        _setPerpBalance(vault, perp * 95 / 100);
        _withdraw(vault, bob, vault.balanceOf(bob));
        assertEq(vault.balanceOf(address(feeRouter)), router, "no fee below the entry price");
    }

    function test_performanceFee_leaderPaysNoneOnOwnShares() public {
        _deposit(vault, alice, 1000e6);
        _gain(5000);
        uint256 router = vault.balanceOf(address(feeRouter));
        uint256 leaderShares = vault.balanceOf(leader);
        uint256 id = _withdraw(vault, leader, leaderShares / 20);
        assertEq(vault.withdrawal(id).shares, leaderShares / 20, "all of it burned");
        assertEq(vault.balanceOf(address(feeRouter)), router);
    }

    /// @dev Shares move only by deposit and withdrawal: no transfer, no transferFrom, for anyone.
    function test_shares_cannotBeTransferred() public {
        uint256 shares = _deposit(vault, alice, 1000e6);
        vm.prank(alice);
        vm.expectRevert(IOpenVault.SharesNotTransferable.selector);
        vault.transfer(bob, shares);

        vm.prank(alice);
        vault.approve(bob, shares);
        vm.prank(bob);
        vm.expectRevert(IOpenVault.SharesNotTransferable.selector);
        vault.transferFrom(alice, bob, shares);

        uint256 leaderShares = vault.balanceOf(leader);
        vm.prank(leader);
        vm.expectRevert(IOpenVault.SharesNotTransferable.selector);
        vault.transfer(alice, leaderShares / 100);
    }

    /// @dev A second deposit at a higher price averages the entry price by shares.
    function test_entryPrice_averagesDeposits() public {
        uint256 first = _deposit(vault, alice, 1000e6);
        uint256 p1 = vault.entryPrice(alice);
        _gain(2000);
        uint256 second = _deposit(vault, alice, 1000e6);
        uint256 p2 = 1000e6 * uint256(1e30) / second;
        assertApproxEqAbs(vault.entryPrice(alice), (first * p1 + second * p2) / (first + second), 2);
    }

    /// @dev HyperCore's fee for the new account is paid from the leader's seed, not shown as the vault's loss.
    function test_activation_accountFeeComesOutOfTheLeadersSeed() public {
        assertEq(vault.sharePrice(), 1e18, "starts at exactly 1");
        assertApproxEqAbs(
            vault.balanceOf(leader) + vault.balanceOf(vault.DEAD_ADDRESS()),
            uint256(vault.netAssets()) * 1e12,
            1,
            "the leader's shares are worth what is left of the seed"
        );
    }

    function test_checkpoint_rollsOncePerWindow() public {
        _setPerpBalance(vault, 1099e6);
        vault.checkpoint();
        assertEq(vault.checkpointPrice(), 1e18, "window not over");

        vm.warp(block.timestamp + 1 days);
        _nextBlocks(1);
        vault.checkpoint();
        assertEq(vault.checkpointPrice(), vault.sharePrice(), "rolled to the price now");
    }

    /*//////////////////////////////////////////////////////////////
                                 Leader
    //////////////////////////////////////////////////////////////*/

    function test_setAgent_neverReusesAnAddress() public {
        vm.startPrank(leader);
        vault.setAgent(agent);
        vault.setAgent(makeAddr("agent2"));
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.AgentReused.selector, agent));
        vault.setAgent(agent);
        vm.stopPrank();

        vm.prank(alice);
        vm.expectRevert(IOpenVault.NotLeader.selector);
        vault.setAgent(makeAddr("agent3"));
    }

    function test_deployToCore_cannotTouchOwedMoney() public {
        uint256 shares = _deposit(vault, alice, 1000e6);
        _requestWithdrawal(vault, alice, shares);
        _nextBlocks(2);
        assertGt(usdc.balanceOf(address(vault)), 0, "Alice's USDC is back on HyperEVM, not paid yet");
        assertGe(vault.queueNeed(), usdc.balanceOf(address(vault)), "and the queue needs all of it");
        vm.prank(leader);
        vm.expectRevert(IOpenVault.ZeroAmount.selector);
        vault.deployToCore();
    }

    function test_leaderMinShare_capsDepositsAndExits() public {
        VaultParams memory params = _params(TradingMode.Agent);
        params.minLeaderShareBps = 1000;
        OpenVault capped = _createVault(params);

        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.LeaderShareTooLow.selector, uint256(1000)));
        capped.deposit(9500e6, type(uint256).max);

        _deposit(capped, alice, 5000e6);

        uint256 leaderShares = capped.balanceOf(leader);
        vm.prank(leader);
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.LeaderShareTooLow.selector, uint256(1000)));
        capped.withdraw(leaderShares / 2, 0, new uint32[](0));

        vm.prank(leader);
        vm.expectRevert(IOpenVault.SharesNotTransferable.selector);
        capped.transfer(bob, leaderShares / 2);
    }

    function test_coreVaultEquityCountsInNav() public {
        address hlp = makeAddr("hlp");
        vm.prank(leader);
        vault.trackCoreVault(hlp);
        CoreSimulatorLib.forceVaultEquity(address(vault), hlp, 300e6, 0);
        assertEq(vault.netAssets(), int256(SEED - 1e6 + 300e6));
        assertEq(_coreVaults(vault).length, 1);
    }

    function test_listsAreAppendOnly() public {
        _allowSpot(107);
        _nextBlocks(1);
        vault = _createVault(TradingMode.Agent);
        vm.startPrank(leader);
        vault.addPerpDex(1);
        vault.addPerpDex(1);
        vault.trackSpot(150, 107);
        vault.trackSpot(150, 107);
        vm.stopPrank();

        assertEq(_markets(vault).length, 0, "agent vaults keep no market list");
        assertEq(_perpDexes(vault).length, 2);
        assertEq(_trackedSpots(vault).length, 1);
    }
}
