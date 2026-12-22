// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {TradingMode, VaultParams} from "../../src/types/VaultTypes.sol";
import {VAULT_TRANSFER_BLOCKS} from "../mocks/LateVaultCoreWriter.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @title H-2 regression: USDC that reaches the vault after the first distribution round is paid to the holders
/// @notice Audit finding H-2 (commit 066aded): after a stop, `distribute` fixed one final price as soon as nothing was
///         left to close and a funds request asked HyperCore for under 1 USDC, then burned every share at it. USDC that
///         was the vault's but not free yet (held by resting spot bids, in a locked Hyperliquid vault, an untracked
///         spot token sold a quarter at a time) reached the contract later and was paid to nobody.
///
///         Fix: the distribution runs in rounds. Each round starts when the walk over holders is finished, asks
///         HyperCore for its free USDC and shares the vault's idle USDC over all shares (`paidPerShare` grows, each
///         holder's `holderPaidPerShare` catches up as they are paid). Shares are not burned, so later rounds (at
///         least DUST_USD idle) pay what arrives after the first.
///
///         Each test keeps the auditor's scenario and then drives the distribution to its end with
///         `VaultTestBase._distributeAll` (repeated by `_distributeAllRounds` while USDC asked from HyperCore by the
///         last call is still landing): the late USDC reaches Alice and Bob and nothing is left in the contract.
///
///         Simulator: hyper-evm-lib keeps a resting spot order pending but always reports `hold` = 0. The tests with
///         resting bids therefore mock the spot-balance precompile (0x801) for the vault's USDC with the simulator's
///         own `total` and `hold` = the notional of the resting bids. The Hyperliquid-vault and untracked-spot tests
///         use no precompile mocks for balances.
contract H2FinalPriceLateUsdcTest is VaultTestBase {
    uint8 internal constant RECOVER_CORE_VAULT = 0;
    uint64 internal constant USDC_TOKEN = 0;
    uint64 internal constant HYPE_SPOT = 107;
    uint64 internal constant HYPE_TOKEN = 150;
    uint32 internal constant HYPE_SPOT_ASSET = 10_107;
    uint64 internal constant HYPE_SPOT_RAW = 25e6; // 25 USD
    uint64 internal constant BID_PX = 24.8e8; // 0.8% under the oracle, inside the 1% band: the bid rests

    address internal hlVault = makeAddr("hlVault");
    address internal outsider = makeAddr("outsider");

    uint256 internal resting; // USDC (6 decimals) held by the vault's resting bids

    function _none() internal pure returns (uint32[] memory) {
        return new uint32[](0);
    }

    function _allowHypeSpot() internal {
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setSpotPx(uint32(HYPE_SPOT), HYPE_SPOT_RAW);
        vm.prank(owner);
        factory.setSpotMarket(HYPE_SPOT, HYPE_PERP, true);
        _nextBlocks(1);
    }

    /// @dev Strict vault listing the HYPE perp and the HYPE/USDC spot pair; alice deposits 50,000, bob 30,000.
    function _strictSpotVault(uint16 performanceFeeBps) internal returns (OpenVault vault) {
        _allowHypeSpot();
        VaultParams memory params = _params(TradingMode.Strict);
        params.performanceFeeBps = performanceFeeBps;
        params.markets = new uint32[](2);
        params.markets[0] = HYPE_PERP;
        params.markets[1] = HYPE_SPOT_ASSET;
        vault = _createVault(params);
        _deposit(vault, alice, 50_000e6);
        _deposit(vault, bob, 30_000e6);
    }

    /// @dev What HyperCore reports for the vault's spot USDC while its bids rest: the same total, `hold` = their USDC.
    function _holdAsHyperCoreWould(OpenVault vault) internal {
        uint64 total = hyperCore.readSpotBalance(address(vault), USDC_TOKEN).total;
        uint64 hold = uint64(resting * 100);
        assertLe(hold, total, "the bids cannot hold more than the account has");
        vm.mockCall(
            HLConstants.SPOT_BALANCE_PRECOMPILE_ADDRESS,
            abi.encode(address(vault), USDC_TOKEN),
            abi.encode(PrecompileLib.SpotBalance({total: total, hold: hold, entryNtl: 0}))
        );
    }

    /// @dev The orders are cancelled: HyperCore releases the hold (the mock goes; the oracle mock is restored).
    function _releaseHold() internal {
        vm.clearMockedCalls();
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
    }

    /// @dev The leader moves `usd` of perp margin to spot and rests it in GTC bids under the market, each within the
    ///      per-order cap (maxOrderNotionalBps of the NAV).
    function _restInBids(OpenVault vault, uint64 usd) internal {
        vm.prank(leader);
        vault.moveUsdc(usd, false);
        _nextBlocks(1);
        uint256 left = usd;
        uint128 cloid = 1;
        while (left >= 20e6) {
            uint256 cap = uint256(vault.netAssets()) * vault.maxOrderNotionalBps() / 10_000;
            uint256 notional = left < cap ? left : cap;
            uint64 sz = uint64(notional * 1e10 / BID_PX / 1e6 * 1e6); // whole lots of 0.01 HYPE
            vm.prank(leader);
            vault.placeOrder(HYPE_SPOT_ASSET, true, BID_PX, sz, false, 2, cloid++);
            uint256 used = uint256(sz) * BID_PX / 1e10;
            resting += used;
            left -= used;
        }
        _nextBlocks(1);
        // The market is at 25, the bids at 24.8: nothing was bought, the USDC is still on spot.
        assertEq(hyperCore.readSpotBalance(address(vault), HYPE_TOKEN).total, 0, "no HYPE bought");
        _holdAsHyperCoreWould(vault);
    }

    /// @dev The distribution is over: every holder has caught up with the last round and the vault holds less than
    ///      a round's worth (DUST_USD) of USDC owed to nobody.
    function _assertAllDistributed(OpenVault vault) internal view {
        assertEq(vault.distributeCursor(), vault.holderCount(), "every holder walked");
        assertEq(vault.holderPaidPerShare(alice), vault.paidPerShare(), "alice caught up");
        // What stays set aside is the dead shares' part (1e15 shares, never paid) and rounding: under 0.01 USDC.
        assertLt(vault.distributionOwed(), 0.01e6, "nothing set aside for a holder left unpaid");
        assertLt(usdc.balanceOf(address(vault)), vault.DUST_USD(), "under a round's worth left in the vault");
    }

    /// @dev `_distributeAll` until two passes in a row start no new round. A pass ends at the first call that pays
    ///      nobody once every holder caught up; that call may just have asked HyperCore for late USDC, which lands a
    ///      block later and is paid by the next pass.
    function _distributeAllRounds(OpenVault vault) internal {
        uint256 idle;
        for (uint256 i = 0; i < 10 && idle < 2; i++) {
            uint256 before = vault.paidPerShare();
            _distributeAll(vault, 100);
            idle = vault.paidPerShare() == before ? idle + 1 : 0;
        }
        require(idle == 2, "rounds never ended");
    }

    /// Steps (strict leader, one block), as in the audit:
    /// 1. Strict vault with the HYPE/USDC spot pair; alice 50,000, bob 30,000. The leader withdraws the own 999 first.
    /// 2. The leader moves all margin to spot and rests it in GTC bids at 24.8 (market 25), within the order cap.
    /// 3. In one block the leader stops the vault with an empty cancel list and calls `distribute(100)`.
    /// 4. The bids are cancelled and anyone keeps calling `distribute`.
    /// Before the fix step 3 fixed the price at 1e-18 USDC and burned every share: alice and bob got 0 and 79,998.16
    /// stayed in the contract. Now step 3 pays nobody and burns nothing (no USDC is free yet); once the bids are
    /// cancelled the rounds pay alice 49,999.999999 and bob 29,999.999999: the whole NAV of 80,000.001.
    function test_fixed_restingBidsUsdcPaidAfterStopAndDistributeInOneBlock() public {
        OpenVault vault = _strictSpotVault(_params(TradingMode.Strict).performanceFeeBps);

        uint256 leaderBefore = usdc.balanceOf(leader);
        uint256 leaderShares = vault.balanceOf(leader);
        vm.prank(leader);
        uint256 own = vault.withdraw(leaderShares, 0, _none());
        _nextBlocks(2);
        vault.processWithdrawal(own, _none());
        assertApproxEqAbs(usdc.balanceOf(leader) - leaderBefore, 999e6, 1e6, "the leader is out, whole");
        _nextBlocks(vault.CORE_CREDIT_BLOCKS() + 1);

        uint256 nav = uint256(vault.netAssets());
        assertApproxEqAbs(nav, 80_000e6, 1e6);
        _restInBids(vault, PrecompileLib.withdrawable(address(vault)));
        assertGt(resting, nav * 999 / 1000, "almost all of it is held by the bids");

        uint256 aliceBefore = usdc.balanceOf(alice);
        uint256 bobBefore = usdc.balanceOf(bob);
        uint256 aliceShares = vault.balanceOf(alice);
        uint256 bobShares = vault.balanceOf(bob);
        vm.startPrank(leader);
        vault.triggerEmergency(0, _none(), _none(), new uint64[](0));
        uint256 paid = vault.distribute(100);
        vm.stopPrank();

        assertEq(paid, 0, "nothing free yet: nobody is paid");
        assertEq(vault.paidPerShare(), 0, "no round started");
        assertEq(vault.balanceOf(alice), aliceShares, "alice keeps her shares");
        assertEq(vault.balanceOf(bob), bobShares, "bob keeps his shares");

        _releaseHold();
        _distributeAllRounds(vault);
        uint256 aliceGot = usdc.balanceOf(alice) - aliceBefore;
        uint256 bobGot = usdc.balanceOf(bob) - bobBefore;
        emit log_named_decimal_uint("NAV before the stop  ", nav, 6);
        emit log_named_decimal_uint("alice paid for 50,000", aliceGot, 6);
        emit log_named_decimal_uint("bob paid for 30,000  ", bobGot, 6);
        assertApproxEqAbs(aliceGot, 50_000e6, 0.01e6, "alice is paid her 50,000");
        assertApproxEqAbs(bobGot, 30_000e6, 0.01e6, "bob is paid his 30,000");
        assertApproxEqAbs(aliceGot + bobGot, nav, 0.01e6, "all of the NAV");
        _assertAllDistributed(vault);
    }

    /// Steps (no bad intent, any caller of `distribute`), as in the audit:
    /// 1. Strict vault, performance fee 0; alice 50,000, bob 30,000 (NAV about 80,999). 24,300 USDC rests in bids.
    ///    The leader stops with an empty cancel list.
    /// 2. Control (state snapshot): the bids are cancelled before `distribute`; alice is paid 50,000, bob 30,000.
    /// 3. Anyone calls `distribute` twice, CORE_CREDIT_BLOCKS + 1 blocks apart, while the bids still rest: the first
    ///    round pays alice 34,999.95 and bob 20,999.97 (70%), as the final price did before the fix.
    /// 4. The bids are cancelled. Before the fix the 24,299.78 was then unclaimable; now a later round pays it: alice
    ///    ends at 50,000 and bob at 30,000.
    function test_fixed_usdcInRestingBidsPaidInLaterRound() public {
        OpenVault vault = _strictSpotVault(0);
        uint256 nav = uint256(vault.netAssets());
        _restInBids(vault, 24_300e6);

        _nextBlocks(vault.CORE_CREDIT_BLOCKS() + 1);
        _holdAsHyperCoreWould(vault);
        _stop(vault);
        uint256 aliceBefore = usdc.balanceOf(alice);
        uint256 bobBefore = usdc.balanceOf(bob);

        // Control: the same stop, the bids cancelled before anyone distributes.
        uint256 snap = vm.snapshotState();
        _releaseHold();
        _distributeAll(vault, 100);
        assertApproxEqAbs(usdc.balanceOf(alice) - aliceBefore, 50_000e6, 2e6, "control: alice is paid in full");
        assertApproxEqAbs(usdc.balanceOf(bob) - bobBefore, 30_000e6, 2e6, "control: bob is paid in full");
        vm.revertToState(snap);
        _holdAsHyperCoreWould(vault); // mocks are not part of the snapshot: the bids still rest

        vm.prank(outsider);
        assertEq(vault.distribute(100), 0, "first call: free USDC asked from HyperCore");
        _nextBlocks(vault.CORE_CREDIT_BLOCKS() + 1);
        _holdAsHyperCoreWould(vault);
        vm.prank(outsider);
        assertEq(vault.distribute(100), 3, "second call: the first round pays leader, alice and bob");
        uint256 firstRound = vault.paidPerShare();
        uint256 aliceFirst = usdc.balanceOf(alice) - aliceBefore;
        uint256 bobFirst = usdc.balanceOf(bob) - bobBefore;
        emit log_named_decimal_uint("first round: alice   ", aliceFirst, 6);
        emit log_named_decimal_uint("first round: bob     ", bobFirst, 6);
        assertApproxEqAbs(aliceFirst, 34_999.95e6, 0.5e6, "first round: alice 34,999.95");
        assertApproxEqAbs(bobFirst, 20_999.97e6, 0.5e6, "first round: bob 20,999.97");

        _releaseHold();
        _distributeAllRounds(vault);
        assertGt(vault.paidPerShare(), firstRound, "a later round paid the late USDC");
        uint256 aliceGot = usdc.balanceOf(alice) - aliceBefore;
        uint256 bobGot = usdc.balanceOf(bob) - bobBefore;
        emit log_named_decimal_uint("NAV before the stop  ", nav, 6);
        emit log_named_decimal_uint("alice paid in all    ", aliceGot, 6);
        emit log_named_decimal_uint("bob paid in all      ", bobGot, 6);
        assertApproxEqAbs(aliceGot, 50_000e6, 0.01e6, "alice ends at 50,000");
        assertApproxEqAbs(bobGot, 30_000e6, 0.01e6, "bob ends at 30,000");
        _assertAllDistributed(vault);
    }

    /// Steps (Agent mode, Hyperliquid vault lock), as in the audit:
    /// 1. Agent-mode vault; alice deposits 10,000 (perp balance about 10,999 with the leader's seed).
    /// 2. The key puts 8,000 into a Hyperliquid vault the leader does not track, locked for one day.
    /// 3. Anyone calls `recover(0, hlVault)`: it stops the vault and, the lock still running, sends nothing yet.
    /// 4. An outsider calls `distribute(0)` twice, CORE_CREDIT_BLOCKS + 1 blocks apart: the first round shares the
    ///    free 2,999; alice receives 2,726.61, as before the fix.
    /// 5. A day later `recover` and `withdrawFromCore` bring the 8,000 back to HyperEVM. Before the fix it stayed in
    ///    the contract; now a later round pays it: alice ends at 10,000 and the leader at 999.
    function test_fixed_recoveredVaultEquityPaidInLaterRound() public {
        OpenVault vault = _createVault(TradingMode.Agent);
        _deposit(vault, alice, 10_000e6);
        uint64 perp = hyperCore.readPerpBalance(address(vault), 0);
        assertApproxEqAbs(perp, 10_999e6, 1e6);

        uint64 parked = 8000e6;
        _setPerpBalance(vault, perp - parked);
        CoreSimulatorLib.forceVaultEquity(address(vault), hlVault, parked, uint64(block.timestamp + 1 days) * 1000);

        vm.prank(keeper);
        vault.recover(RECOVER_CORE_VAULT, abi.encode(hlVault));
        assertTrue(vault.emergency(), "recover stopped the vault");

        uint256 aliceBefore = usdc.balanceOf(alice);
        uint256 leaderBefore = usdc.balanceOf(leader);
        _nextBlocks(vault.CORE_CREDIT_BLOCKS() + 1);
        vm.prank(outsider);
        assertEq(vault.distribute(0), 0, "first call: free USDC asked from HyperCore");
        _nextBlocks(vault.CORE_CREDIT_BLOCKS() + 1);
        vm.prank(outsider);
        vault.distribute(0);
        assertGt(vault.paidPerShare(), 0, "second call: the first round starts without the 8,000");
        vm.prank(keeper);
        vault.distribute(100);

        uint256 aliceFirst = usdc.balanceOf(alice) - aliceBefore;
        uint256 leaderFirst = usdc.balanceOf(leader) - leaderBefore;
        assertApproxEqAbs(aliceFirst + leaderFirst, perp - parked, 1e6, "the first round shares the free 2,999");
        assertApproxEqAbs(aliceFirst, 2726.61e6, 0.01e6, "first round: alice 2,726.61");

        vm.warp(block.timestamp + 1 days + 1);
        vm.prank(keeper);
        vault.recover(RECOVER_CORE_VAULT, abi.encode(hlVault));
        _nextBlocks(VAULT_TRANSFER_BLOCKS);
        assertEq(hyperCore.readPerpBalance(address(vault), 0), parked, "the 8,000 is back on the perp account");
        vm.prank(keeper);
        vault.withdrawFromCore(parked);
        _nextBlocks(2);
        assertApproxEqAbs(usdc.balanceOf(address(vault)), parked, 1e3, "the 8,000 reached the vault contract");

        _distributeAll(vault, 100);
        uint256 alicePaid = usdc.balanceOf(alice) - aliceBefore;
        uint256 leaderPaid = usdc.balanceOf(leader) - leaderBefore;
        emit log_named_decimal_uint("alice paid in all for 10,000", alicePaid, 6);
        emit log_named_decimal_uint("leader paid in all for 999  ", leaderPaid, 6);
        assertApproxEqAbs(alicePaid, 10_000e6, 0.01e6, "alice ends at 10,000");
        assertApproxEqAbs(alicePaid + leaderPaid, perp, 0.01e6, "the whole 10,999");
        _assertAllDistributed(vault);
    }

    /// Steps (Agent mode, untracked spot token sold after the stop), as in the audit:
    /// 1. Agent-mode vault, drawdown stop off; alice deposits 10,000. The key spent 8,000 USDC on 320 HYPE, a token
    ///    the vault does not track, so the NAV values it at 0.
    /// 2. The leader stops the vault; `sellUntrackedSpot` sells the first quarter (80 HYPE, 2,000 USDC).
    /// 3. An outsider calls `distribute(0)` twice: the first round shares the free 4,999; alice receives 4,544.23,
    ///    as before the fix.
    /// 4. The sales go on, a quarter per EMERGENCY_STEP_DELAY; 18 sales fetch 5,963.36 USDC. Before the fix nobody
    ///    could claim it; now later rounds pay it: alice ends at 9,965.96 and the leader at 995.60.
    function test_fixed_untrackedSpotSoldLaterPaidInLaterRound() public {
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setSpotPx(uint32(HYPE_SPOT), HYPE_SPOT_RAW);
        VaultParams memory params = _params(TradingMode.Agent);
        params.maxDrawdownBps = 10_000;
        OpenVault vault = _createVault(params);
        _deposit(vault, alice, 10_000e6);
        uint64 perp = hyperCore.readPerpBalance(address(vault), 0);
        _setPerpBalance(vault, perp - 8000e6);
        CoreSimulatorLib.forceSpotBalance(address(vault), HYPE_TOKEN, 320e8);

        _stop(vault);
        uint256 aliceBefore = usdc.balanceOf(alice);
        uint256 leaderBefore = usdc.balanceOf(leader);
        vm.prank(keeper);
        vault.sellUntrackedSpot(HYPE_TOKEN, HYPE_SPOT);

        _nextBlocks(vault.CORE_CREDIT_BLOCKS() + 1);
        vm.prank(outsider);
        assertEq(vault.distribute(0), 0, "first call: free USDC asked from HyperCore");
        _nextBlocks(vault.CORE_CREDIT_BLOCKS() + 1);
        vm.prank(outsider);
        vault.distribute(0);
        assertGt(vault.paidPerShare(), 0, "the first round starts after the first quarter");
        vm.prank(keeper);
        vault.distribute(100);

        uint256 aliceFirst = usdc.balanceOf(alice) - aliceBefore;
        uint256 leaderFirst = usdc.balanceOf(leader) - leaderBefore;
        assertApproxEqAbs(aliceFirst + leaderFirst, 4999e6, 1e6, "the free margin and the first quarter");
        assertApproxEqAbs(aliceFirst, 4544.23e6, 0.01e6, "first round: alice 4,544.23");

        uint256 steps;
        for (uint256 i = 0; i < 40; i++) {
            vm.warp(block.timestamp + vault.EMERGENCY_STEP_DELAY());
            vm.prank(keeper);
            try vault.sellUntrackedSpot(HYPE_TOKEN, HYPE_SPOT) {
                steps++;
            } catch {
                break;
            }
            _nextBlocks(1);
        }
        uint64 proceeds = hyperCore.readSpotBalance(address(vault), USDC_TOKEN).total / 100;
        emit log_named_uint("sales after the first round", steps);
        emit log_named_decimal_uint("USDC they fetched          ", proceeds, 6);
        assertApproxEqAbs(proceeds, 5963.36e6, 0.01e6, "18 more sales fetch 5,963.36");

        _distributeAllRounds(vault);
        uint256 alicePaid = usdc.balanceOf(alice) - aliceBefore;
        uint256 leaderPaid = usdc.balanceOf(leader) - leaderBefore;
        emit log_named_decimal_uint("alice paid in all for 10,000", alicePaid, 6);
        emit log_named_decimal_uint("leader paid in all for 999  ", leaderPaid, 6);
        assertApproxEqAbs(alicePaid + leaderPaid, 4999e6 + proceeds, 1e6, "the sales reach the holders");
        assertApproxEqAbs(alicePaid, 9965.96e6, 0.01e6, "alice ends at 9,965.96");
        _assertAllDistributed(vault);
    }
}
