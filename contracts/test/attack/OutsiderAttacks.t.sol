// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Vm} from "forge-std/Vm.sol";

import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {VaultAccount} from "../../src/VaultAccount.sol";
import {VaultAccountFactory} from "../../src/VaultAccountFactory.sol";
import {VaultFactory} from "../../src/VaultFactory.sol";
import {IOpenVault} from "../../src/interfaces/IOpenVault.sol";
import {TradingMode, VaultParams} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @notice Outsider / depositor attacks, kept as regression tests: each passes when the attack FAILS (or, for the one
///         left as it is, documents the owner's lever).
contract OutsiderAttacksTest is VaultTestBase {
    address internal attacker = makeAddr("attacker");
    address internal accomplice = makeAddr("accomplice");

    function _user(OpenVault vault, address who, uint256 amount) internal {
        _fund(who, amount);
        _approveVault(vault, who);
    }

    function _value(OpenVault vault, address who) internal view returns (uint256) {
        return vault.balanceOf(who) * vault.sharePrice() / 1e30;
    }

    function _hype() internal pure returns (uint32[] memory m) {
        m = new uint32[](1);
        m[0] = HYPE_PERP;
    }

    /*//////////////////////////////////////////////////////////////
        1. Drawdown confirmation: two separate dips no longer stop the vault
    //////////////////////////////////////////////////////////////*/

    /// Two unrelated one-block dips, hours apart, with nobody sighting in between: the second starts a new
    /// confirmation instead of stopping the vault.
    function test_fixed_drawdown_twoSeparateDipsDoNotStopTheVault() public {
        OpenVault vault = _createVault(TradingMode.Agent); // maxDrawdownBps = 2000
        _deposit(vault, alice, 1000e6);
        uint64 perp = hyperCore.readPerpBalance(address(vault), 0);

        // Dip #1 (e.g. a wick) lasting one block.
        _setPerpBalance(vault, perp / 2);
        vm.prank(attacker);
        vault.triggerEmergency(0, new uint32[](0), new uint32[](0), new uint64[](0));
        uint64 first = vault.drawdownSeenAt();
        assertGt(first, 0);
        // Price fully recovers for hours; nobody syncs (no keeper exists).
        _setPerpBalance(vault, perp);
        vm.warp(block.timestamp + 3 hours);
        // Dip #2, unrelated, one block.
        _setPerpBalance(vault, perp / 2);
        vm.prank(attacker);
        vault.triggerEmergency(0, new uint32[](0), new uint32[](0), new uint64[](0));
        assertFalse(vault.emergency(), "two one-block dips do not stop the vault");
        assertEq(vault.drawdownSeenAt(), block.timestamp, "the confirmation starts again");
    }

    /*//////////////////////////////////////////////////////////////
        2. Late CoreDepositWallet credit: no cheap shares
    //////////////////////////////////////////////////////////////*/

    /// The deposit's credit lands after the next EVM block: the NAV keeps counting it in flight until HyperCore shows
    /// it, and while it is missing nobody buys in at all (audit C-1), so an accomplice cannot use the gap.
    function test_fixed_lateDepositCredit_noCheapShares() public {
        OpenVault vault = _createVault(TradingMode.Agent);
        _deposit(vault, alice, 10_000e6);
        _user(vault, attacker, 50_000e6);
        _user(vault, accomplice, 10_000e6);
        uint256 aliceBefore = _value(vault, alice);

        vm.prank(attacker);
        vault.deposit(50_000e6, type(uint256).max);
        // Next EVM block, Circle's credit not landed yet (no flush).
        CoreSimulatorLib.nextBlock();
        uint256 dipPrice = vault.sharePrice();
        uint256 sentIn = vault.pendingToCoreBlock();
        vm.prank(accomplice);
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.NotReady.selector, sentIn + _creditBlocks()));
        vault.deposit(10_000e6, type(uint256).max);
        // Credits land; then the accomplice's deposit goes through at the fair price.
        _nextBlocks(2);
        vm.prank(accomplice);
        vault.deposit(10_000e6, type(uint256).max);

        uint256 gang = _value(vault, attacker) + _value(vault, accomplice);
        emit log_named_uint("price in the gap (1e18 = 1 USDC)", dipPrice);
        emit log_named_uint("attacker+accomplice paid", 60_000e6);
        emit log_named_uint("attacker+accomplice worth", gang);
        assertApproxEqRel(dipPrice, 1e18, 0.001e18, "the price in the gap counts the deposit");
        assertLe(gang, 60_000e6 + 1e6, "no gain for the gang");
        assertGe(_value(vault, alice) + 1e6, aliceBefore, "alice keeps her value");
    }

    /// The in-flight count is bounded: a credit that never shows stops counting after CORE_CREDIT_BLOCKS.
    function test_fixed_lateDepositCredit_countedAtMostKBlocks() public {
        OpenVault vault = _createVault(TradingMode.Agent);
        _deposit(vault, alice, 10_000e6);
        _user(vault, attacker, 5000e6);
        int256 before = vault.netAssets();
        vm.prank(attacker);
        vault.deposit(5000e6, type(uint256).max);
        for (uint256 i = 0; i < _creditBlocks() - 1; i++) {
            CoreSimulatorLib.nextBlock();
        }
        assertApproxEqAbs(vault.netAssets(), before + 5000e6, 1e6, "still in flight");
        CoreSimulatorLib.nextBlock();
        assertApproxEqAbs(vault.netAssets(), before, 1e6, "no longer counted");
    }

    /*//////////////////////////////////////////////////////////////
        3. Overdue trigger: withdraw with an empty market list
    //////////////////////////////////////////////////////////////*/

    /// A strict vault closes its own markets whatever the caller lists: the withdrawal gets paid and cannot be used
    /// to stop the vault a day later.
    function test_fixed_withdrawWithNoMarkets_strictClosesItsOwn() public {
        OpenVault vault = _createVault(TradingMode.Strict);
        _user(vault, attacker, 100e6);
        _deposit(vault, attacker, 100e6);
        // Leader uses nearly all margin: ~5400 notional at 5x on ~1099 NAV.
        _openHypeLong(vault, 216e8);

        uint256 shares = vault.balanceOf(attacker);
        vm.prank(attacker);
        uint256 id = vault.withdraw(shares, 0, WITHDRAW_SLIPPAGE_BPS, new uint32[](0));
        assertTrue(_closes(vault, id), "it had to close");
        // (Since review 2 its round waits for the leader's order just before to land, then goes out.)
        assertTrue(_processUntilPaid(vault, id, new uint32[](0), 12), "anyone gets it paid without a market list");
        assertTrue(vault.withdrawal(id).tried, "and it closed the vault's own market");

        vm.warp(block.timestamp + vault.WITHDRAWAL_GRACE());
        vm.prank(attacker);
        vm.expectRevert(IOpenVault.EmergencyConditionNotMet.selector);
        vault.triggerEmergency(id, new uint32[](0), new uint32[](0), new uint64[](0));
        assertFalse(vault.emergency());
    }

    /// Agent mode keeps the caller's list (markets are open), but a request whose own round closed nothing while
    /// positions were open cannot stop the vault as overdue.
    function test_fixed_withdrawWithNoMarkets_agentCannotStopTheVault() public {
        VaultParams memory p = _params(TradingMode.Agent);
        p.maxDrawdownBps = 10_000;
        OpenVault vault = _createVault(p);
        _user(vault, attacker, 100e6);
        _deposit(vault, attacker, 100e6);
        _openHypeLong(vault, 216e8);

        uint256 shares = vault.balanceOf(attacker);
        vm.prank(attacker);
        uint256 id = vault.withdraw(shares, 0, WITHDRAW_SLIPPAGE_BPS, new uint32[](0));
        assertTrue(_closes(vault, id), "it had to close");
        assertFalse(vault.withdrawal(id).tried, "but listed no market");
        assertTrue(vault.withdrawal(id).resolved, "nothing sent: resolved at once, charged in full");
        _nextBlocks(2);
        vault.processWithdrawal(id);
        _nextBlocks(2);
        assertFalse(_paid(vault, id));

        vm.warp(block.timestamp + vault.WITHDRAWAL_GRACE());
        vm.prank(attacker);
        vm.expectRevert(IOpenVault.EmergencyConditionNotMet.selector);
        vault.triggerEmergency(id, new uint32[](0), new uint32[](0), new uint64[](0));

        // It waits for free USDC: the leader closes some of the position, and anyone's call pays it.
        _open(vault, HYPE_PERP, HYPE_ORACLE_RAW, 24e8, 100e8, false);
        assertTrue(_processUntilPaid(vault, id, _hype(), 6));
    }

    /*//////////////////////////////////////////////////////////////
        4. Front-running the unclosed-withdrawal window
    //////////////////////////////////////////////////////////////*/

    /// Was: the 10%/day "closes nothing" allowance was each holder's own, so a front-running withdrawal used up only
    /// the attacker's and the victim still closed nothing. Rule changed 2026-12-25 (no unclosed allowance): every
    /// withdrawal closes its own share and pays for it, so there is no allowance to front-run. Both close; the
    /// victim's charge moves only by the same-block effect of the front-runner's closes not being in the positions
    /// yet (its share is taken of the block-start positions over a smaller supply): well under 0.05% of the amount.
    function test_fixed_frontRunUnclosedWindow_victimUnaffected() public {
        OpenVault vault = _createVault(TradingMode.Agent);
        _deposit(vault, alice, 10_000e6);
        _user(vault, attacker, 10_000e6);
        _deposit(vault, attacker, 10_000e6);
        _openHypeLong(vault, 2000e8); // 50,000 notional, plenty of free margin left

        uint256 victimShares = 900e6 * 1e30 / vault.sharePrice();
        uint256 snap = vm.snapshotState();
        vm.prank(alice);
        uint256 idA = vault.withdraw(victimShares, 0, WITHDRAW_SLIPPAGE_BPS, _hype());
        uint256 owedAlone = _owed(vault, idA);
        assertTrue(_closes(vault, idA), "alone, the victim closes her share");
        vm.revertToState(snap);

        // Front-run: ~1,000 USDC (10% of the attacker's own position); it closes the attacker's own share.
        uint256 frontShares = 1000e6 * 1e30 / vault.sharePrice();
        vm.prank(attacker);
        uint256 idF = vault.withdraw(frontShares, 0, WITHDRAW_SLIPPAGE_BPS, _hype());
        assertTrue(_closes(vault, idF), "the front-runner closes its own share");
        vm.prank(alice);
        uint256 idB = vault.withdraw(victimShares, 0, WITHDRAW_SLIPPAGE_BPS, _hype());
        uint256 owedAfter = _owed(vault, idB);
        emit log_named_uint("victim owed, alone", owedAlone);
        emit log_named_uint("victim owed, front-run", owedAfter);
        assertApproxEqRel(owedAfter, owedAlone, 0.0005e18, "the front-run barely moves the victim's charge");
        assertTrue(_closes(vault, idB), "and she closes her own share as before");
    }

    /*//////////////////////////////////////////////////////////////
        5. sellUntrackedSpot is banded under the highest price seen
    //////////////////////////////////////////////////////////////*/

    /// After a stop, anyone sells 25% of an untracked token per minute. Once its price was seen at 25 USD, an
    /// attacker who pushes the thin book to 12.5 USD cannot buy it below 25 USD minus the band.
    function test_fixed_sellUntrackedSpot_pushedBookPrice() public {
        OpenVault vault = _createVault(TradingMode.Agent);
        CoreSimulatorLib.forceSpotBalance(address(vault), HYPE_TOKEN, 1000e8);
        vm.prank(leader);
        vault.triggerEmergency(0, new uint32[](0), new uint32[](0), new uint64[](0));

        // A first step at the fair book price (25 USD; spotPx has 6 decimals here) records it.
        CoreSimulatorLib.setSpotPx(uint32(HYPE_SPOT), 25e6);
        vault.sellUntrackedSpot(HYPE_TOKEN, HYPE_SPOT);
        vm.warp(block.timestamp + vault.EMERGENCY_STEP_DELAY());

        // Attacker pushes the spot book to 12.5 USD.
        CoreSimulatorLib.setSpotPx(uint32(HYPE_SPOT), 12.5e6);
        vm.recordLogs();
        vm.prank(attacker);
        vault.sellUntrackedSpot(HYPE_TOKEN, HYPE_SPOT);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        uint64 limitPx;
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].emitter != CORE_WRITER) continue;
            bytes memory data = abi.decode(logs[i].data, (bytes));
            bytes memory args = new bytes(data.length - 4);
            for (uint256 j = 0; j < args.length; j++) {
                args[j] = data[j + 4];
            }
            (,, limitPx,,,,) = abi.decode(args, (uint32, bool, uint64, uint64, bool, uint8, uint128));
        }
        emit log_named_uint("sell limit (1e8)", limitPx);
        assertGe(limitPx, 25e8 * (10_000 - vault.EMERGENCY_PRICE_BAND_BPS()) / 10_000, "never below the ratchet");
    }

    /*//////////////////////////////////////////////////////////////
        6. VaultAccountFactory gas budget (left as it is)
    //////////////////////////////////////////////////////////////*/

    /// Not changed in code: sybils with 10 USDC each (which they get back) can spend the platform's HYPE budget for
    /// new accounts' gas. The owner's lever is setGasPerAccount: at zero the budget no longer drains.
    function test_known_vaultAccountFactory_gasBudget_ownerLowersGasPerAccount() public {
        VaultAccountFactory accounts =
            new VaultAccountFactory(address(new VaultAccount()), owner, address(feeRouter), 0);
        vm.deal(address(accounts), 1 ether);
        vm.prank(owner);
        accounts.setGasPerAccount(0);
        address hlp = makeAddr("hlp");
        for (uint256 i = 0; i < 20; i++) {
            address sybil = address(uint160(0xB0B0 + i));
            deal(address(usdc), sybil, 10e6);
            vm.startPrank(sybil);
            usdc.approve(address(accounts), 10e6);
            accounts.deposit(hlp, 10e6);
            vm.stopPrank();
        }
        assertEq(address(accounts).balance, 1 ether, "no platform gas spent");
    }

    /*//////////////////////////////////////////////////////////////
                              Liveness
    //////////////////////////////////////////////////////////////*/

    /// A tracked spot token's oracle that reverts no longer freezes exits: the token counts as zero (read with a
    /// fixed gas allowance), deposits wait, and withdrawals, checkpoints and the stop go on.
    function test_fixed_trackedSpotOracleRevert_exitsContinue() public {
        vm.prank(owner);
        factory.setSpotMarket(HYPE_SPOT, HYPE_PERP, true);
        VaultParams memory params = _params(TradingMode.Strict);
        params.markets = new uint32[](2);
        params.markets[0] = HYPE_PERP;
        params.markets[1] = HYPE_SPOT_ASSET;
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        OpenVault vault = _createVault(params);
        uint256 shares = _deposit(vault, alice, 1000e6);
        // The vault bought the token (a strict vault tracks a listed token from its first buy).
        vm.prank(leader);
        vault.placeOrder(HYPE_SPOT_ASSET, true, 25e8, 1e8, false, 3, 0);
        CoreSimulatorLib.forceSpotBalance(address(vault), HYPE_TOKEN, 1e8);
        _nextBlocks(_creditBlocks() + 1);

        vm.mockCallRevert(HLConstants.ORACLE_PX_PRECOMPILE_ADDRESS, abi.encode(HYPE_PERP), "");
        vm.prank(bob);
        vm.expectRevert(IOpenVault.OracleUnavailable.selector);
        vault.deposit(100e6, type(uint256).max);
        vault.checkpoint();

        vm.prank(alice);
        uint256 id = vault.withdraw(shares / 20, 0, WITHDRAW_SLIPPAGE_BPS, new uint32[](0));
        assertTrue(_processUntilPaid(vault, id, new uint32[](0), 4), "withdrawals go on");

        vm.prank(leader);
        vault.triggerEmergency(0, new uint32[](0), new uint32[](0), new uint64[](0));
        assertTrue(vault.emergency());
    }

    /// minLeaderShareBps = 10000 is refused by the factory (at most 90%), so no vault can be created that never
    /// activates.
    function test_fixed_minLeaderShare100_refused() public {
        VaultParams memory params = _params(TradingMode.Agent);
        params.minLeaderShareBps = 10_000;
        vm.prank(leader);
        vm.expectRevert(abi.encodeWithSelector(VaultFactory.InvalidParams.selector, "minLeaderShareBps"));
        factory.createVault{value: CREATION_FEE}(params, SEED);
    }
}
