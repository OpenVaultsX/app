// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {IOpenVault} from "../../src/interfaces/IOpenVault.sol";
import {TradingMode, VaultParams} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @notice Independent review of feat/no-market-caps: a strict withdrawal's held-back worst case (closeSlippageBps +
///         taker fee on its share of the notional) came back after measurement only when the vault held at most
///         CLOSES_PER_CALL (8) active assets. With 9 or more it was kept at once (`UNMEASURED`), and the `_settleCost`
///         exception "the leader's orders cannot make someone else's exit pay the worst case" was skipped on that path.
///         The leader decided the count: one opening order that did not fill activated a 9th listed market, and a
///         resting order counted on it kept it from being pruned for as long as the leader liked (H-3).
///
///         Fixed: "fits one call" counts only the perps the withdrawal's closes would send (a position whose slice
///         reaches the exchange minimum; flat markets cost a round no place), so a flat 9th market changes nothing;
///         the leader's orders and USD moves within the window make an unmeasured round cost a non-leader nothing; and
///         the hold is at most MAX_HOLD_BPS (5%) of what the withdrawal is worth. M-1: only one measurement runs at a
///         time and other withdrawals' closes wait for it, so a griefer's withdrawal no longer voids the next one's.
contract ReviewWorstCaseTest is VaultTestBase {
    uint8 internal constant GTC = 2;
    uint8 internal constant IOC = 3;
    uint32 internal constant COUNT = 9;

    function setUp() public override {
        super.setUp();
        PrecompileLib.PerpAssetInfo memory info = PrecompileLib.PerpAssetInfo({
            coin: "TEST", marginTableId: 52, szDecimals: 2, maxLeverage: 40, onlyIsolated: false
        });
        for (uint32 i = 0; i < COUNT; i++) {
            if (i > 0) hyperCore.registerPerpAssetInfo(HYPE_PERP + i, info);
            _mockOraclePx(HYPE_PERP + i, HYPE_ORACLE_RAW);
            CoreSimulatorLib.setMarkPx(HYPE_PERP + i, HYPE_ORACLE_RAW);
        }
    }

    /// @dev A strict vault listing 9 perps, Alice's 20,000 USDC, and `open` positions of `size` each.
    function _vault(uint16 slippageBps, uint32 exposureBps, uint32 leverage, uint64 size, uint32 open)
        internal
        returns (OpenVault vault)
    {
        VaultParams memory params = _params(TradingMode.Strict);
        params.markets = new uint32[](COUNT);
        for (uint32 i = 0; i < COUNT; i++) {
            params.markets[i] = HYPE_PERP + i;
        }
        params.closeSlippageBps = slippageBps;
        params.maxExposureBps = exposureBps;
        vault = _createVault(params);
        _deposit(vault, alice, 20_000e6);
        for (uint32 i = 0; i < open; i++) {
            _open(vault, HYPE_PERP + i, HYPE_ORACLE_RAW, 26e8, size, true);
            CoreSimulatorLib.forcePerpLeverage(address(vault), HYPE_PERP + i, leverage);
        }
        _nextBlocks(_creditBlocks() + 2);
    }

    /// @dev Drives every withdrawal record (refunds included) until nothing is owed; returns what `who` received.
    function _drive(OpenVault vault, address who, uint256 before) internal returns (uint256) {
        for (uint256 i = 0; i < 20 && vault.totalOwed() > 0; i++) {
            // Every record: a hold is settled by a call naming its own withdrawal.
            for (uint256 id = 0; id < vault.nextWithdrawalId(); id++) {
                vm.prank(keeper);
                try vault.processWithdrawal(id, new uint32[](0)) {} catch {}
                // A retry round once free USDC cannot cover it (the site calls it while USDC is missing).
                vm.prank(keeper);
                try vault.closeFor(id, new uint32[](0)) {} catch {}
            }
            _nextBlocks(2);
            vm.warp(block.timestamp + _retryDelay());
        }
        assertEq(vault.totalOwed(), 0, "all paid");
        return usdc.balanceOf(who) - before;
    }

    /// @notice Regression for F3 (H-3). The same withdrawal (a quarter of Alice's shares, ~2.4x vault) with and
    ///         without one opening IOC the leader sends just before it on the 9th listed market (0.5% off the mark: it
    ///         fills nothing). Was: with it the round needed two calls and the hold was kept in full. Fixed: a round
    ///         spread over calls is measured as one (review 2), so the 9th market costs a call, not the hold. Since
    ///         RA-6 a call stops at its CLOSES_PER_CALL-th order: the next call sends the 8 perp closes (the
    ///         withdrawal's own walks now cover 9 markets) and the one after walks the flat 9th; the leader's order in
    ///         the window makes the cost nothing for Alice.
    function test_fixed_leaderFlipsToNineActive_holdComesBack() public {
        OpenVault vault = _vault(200, 30_000, 5, 250e8, COUNT - 1); // 8 x 6,250 = 50,000 notional on 21,000
        uint256 quarter = vault.balanceOf(alice) / 4;
        uint256 snap = vm.snapshotState();

        // A: 8 active, measured.
        uint256 before = usdc.balanceOf(alice);
        vm.prank(alice);
        vault.withdraw(quarter, 0, new uint32[](0));
        uint256 heldA = vault.totalHeld();
        assertGt(heldA, 0, "worst case held until measured");
        uint256 receivedA = _drive(vault, alice, before);
        vm.revertToState(snap);

        // B: the leader activates a 9th market in the same block with an order that fills nothing. (Since review 2 the
        // round waits `coreCreditBlocks` for the leader's order to land, then goes out and is measured.)
        before = usdc.balanceOf(alice);
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP + 8, true, 24.875e8, 1e6, false, IOC, 0);
        vm.prank(alice);
        uint256 id = vault.withdraw(quarter, 0, new uint32[](0));
        assertGt(vault.totalHeld(), 0, "not kept at once: held until measured");
        assertEq(vault.nextWithdrawalId(), id + 1);
        vm.prank(keeper);
        vm.expectPartialRevert(IOpenVault.NotReady.selector);
        vault.closeFor(id, new uint32[](0));
        _nextBlocks(_creditBlocks() + 1);
        vm.prank(keeper);
        vault.closeFor(id, new uint32[](0));
        (, bool done) = vault.closedInRound(id, HYPE_PERP);
        assertFalse(done, "the call stops at its 8th order");
        vm.prank(keeper);
        vault.closeFor(id, new uint32[](0));
        (, done) = vault.closedInRound(id, HYPE_PERP);
        assertTrue(done, "the next call walks the flat 9th market");
        uint256 receivedB = _drive(vault, alice, before);

        emit log_named_uint("held back (worst case)", heldA);
        emit log_named_uint("alice received, 8 active (measured)", receivedA);
        emit log_named_uint("alice received, leader added a 9th", receivedB);
        assertGe(receivedB + 1e6, receivedA, "nothing forfeited");
    }

    /// @notice Regression for F3 (H-3), standing version: a counted resting order (cloid) keeps the flat 9th market
    ///         active and unprunable. Was: every later withdrawal forfeited its hold. Fixed: a month later the round
    ///         goes out in one call, is measured, and what it did not cost comes back.
    function test_fixed_restingOrderKeepsNinthActive_exitStillMeasured() public {
        OpenVault vault = _vault(200, 30_000, 5, 250e8, COUNT - 1);
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP + 8, true, 24.875e8, 1e6, false, GTC, 42);
        _nextBlocks(_pruneBlocks() + 2);
        vm.warp(block.timestamp + 30 days);
        vm.prank(keeper);
        vm.expectRevert(IOpenVault.CannotPrune.selector);
        vault.prune(HYPE_PERP + 8);

        uint256 quarter = vault.balanceOf(alice) / 4;
        vm.prank(alice);
        uint256 id = vault.withdraw(quarter, 0, new uint32[](0));
        assertGt(vault.totalHeld(), 0, "held until measured");
        // The round goes out once the withdrawal's own funds request has landed (`coreCreditBlocks`, review 2), and
        // the call after it settles it.
        for (uint256 i = 0; i < 2 * _creditBlocks() && vault.totalHeld() > 0; i++) {
            _nextBlocks(1);
            vm.prank(keeper);
            vault.processWithdrawal(id, new uint32[](0));
        }
        assertEq(vault.totalHeld(), 0, "settled");
        assertEq(vault.nextWithdrawalId(), id + 2, "measured: a refund record");
    }

    /// @notice H-3: nine real positions, more perp slices than one call takes. Was: the round could not be measured;
    ///         with no leader activity the worst case was kept, with the leader's activity in the window nothing was
    ///         (the leader exception, which let him exempt his own second address: review 2). Since review 2 the round
    ///         is measured over its two calls, and the leader's order, `moveUsdc` or `withdrawFromCore` just before the
    ///         withdrawal only delays it by `coreCreditBlocks`: Alice is measured either way and pays the same.
    function test_fixed_nineSlicesMeasuredOverTwoCalls_leaderActivityOnlyDelays() public {
        OpenVault vault = _vault(200, 50_000, 5, 250e8, COUNT); // 9 x 6,250 = 56,250 notional on 21,000
        uint256 quarter = vault.balanceOf(alice) / 4;
        uint256 snap = vm.snapshotState();

        uint256 received;
        for (uint256 k = 0; k < 4; k++) {
            vm.startPrank(leader);
            if (k == 1) vault.placeOrder(HYPE_PERP + 8, true, 24.875e8, 1e6, false, IOC, 0);
            else if (k == 2) vault.moveUsdc(1e6, true);
            else if (k == 3) vault.withdrawFromCore(1e6);
            vm.stopPrank();
            uint256 before = usdc.balanceOf(alice);
            vm.prank(alice);
            uint256 id = vault.withdraw(quarter, 0, new uint32[](0));
            assertGt(vault.totalHeld(), 0, "held until measured");
            uint256 got = _drive(vault, alice, before);
            assertGt(vault.nextWithdrawalId(), id + 1, "measured: a refund record");
            if (k == 0) received = got;
            else assertApproxEqAbs(got, received, 1e6, "the leader's activity changes nothing for Alice");
            vm.revertToState(snap);
        }
    }

    /// @notice Regression for OD-2 / M-1. Was: a holder's (Bob, as big as Alice) 20 USDC withdrawal in the same block
    ///         before Alice's exit made her closes unmeasured, her hold was kept, and Bob's shares were worth more for
    ///         it. Fixed: a slice under the exchange minimum is no close (no fee, no round), and a withdrawal whose
    ///         closes do go out is measured alone, the next one's closes waiting for it. Bob gains nothing.
    function test_fixed_OD2_grieferGainsNothing() public {
        OpenVault vault = _vault(200, 30_000, 5, 250e8, COUNT - 1);
        _deposit(vault, bob, 20_000e6);
        uint256 quarter = vault.balanceOf(alice) / 4;
        uint256 tiny = vault.balanceOf(bob) / 1000; // ~20 USDC
        uint256 snap = vm.snapshotState();

        vm.prank(alice);
        vault.withdraw(quarter, 0, new uint32[](0));
        _drive(vault, alice, usdc.balanceOf(alice));
        uint256 bobA = (vault.balanceOf(bob) + tiny) * vault.sharePrice() / 1e30;
        vm.revertToState(snap);

        vm.prank(bob);
        vault.withdraw(tiny, 0, new uint32[](0));
        vm.prank(alice);
        vault.withdraw(quarter, 0, new uint32[](0));
        uint256 bobBefore = usdc.balanceOf(bob);
        _drive(vault, alice, usdc.balanceOf(alice));
        uint256 bobB = vault.balanceOf(bob) * vault.sharePrice() / 1e30 + (usdc.balanceOf(bob) - bobBefore);
        emit log_named_uint("bob's worth, alice alone", bobA);
        emit log_named_uint("bob's worth, his withdrawal first", bobB);
        assertLe(bobB, bobA + 1e6, "the griefer keeps nothing of Alice's hold");
    }

    /// @notice M-1 with a griefer large enough that his own closes go out (Bob withdraws a tenth, same block, before
    ///         Alice). Both are measured: Alice's closes wait for Bob's measurement, then go out; neither forfeits.
    function test_fixed_overlappingWithdrawals_bothMeasured() public {
        OpenVault vault = _vault(200, 30_000, 5, 250e8, COUNT - 1);
        _deposit(vault, bob, 20_000e6);
        uint256 quarter = vault.balanceOf(alice) / 4;
        uint256 tenth = vault.balanceOf(bob) / 10;
        vm.prank(bob);
        uint256 bobId = vault.withdraw(tenth, 0, new uint32[](0));
        uint256 bobHeld = vault.totalHeld();
        vm.prank(alice);
        uint256 aliceId = vault.withdraw(quarter, 0, new uint32[](0));
        uint256 aliceHeld = vault.totalHeld() - bobHeld;
        (, bool sent) = vault.closedInRound(aliceId, HYPE_PERP);
        assertFalse(sent, "Alice's closes wait for Bob's measurement");
        uint256 next = vault.nextWithdrawalId();
        _drive(vault, alice, usdc.balanceOf(alice));
        assertEq(vault.nextWithdrawalId(), next + 2, "both refunded what their closes did not cost");
        assertGt(aliceHeld, 0);
        assertTrue(vault.withdrawal(bobId).paid && vault.withdrawal(aliceId).paid);
    }

    /// @notice Regression for the F3 magnitude: closeSlippageBps 300 (the factory's maximum) and ~10x leverage over
    ///         nine real positions. Was: the round could not be measured and about 30% of what the withdrawal is worth
    ///         was kept; then the hold was capped at 5%. Since review 2 the round is measured over its two calls and
    ///         the hold is the whole worst case (a measured cost is never capped; only what an unmeasured round keeps
    ///         is): about 30% is held for a block or two and comes back down to the real cost.
    function test_fixed_magnitudeAtTenTimes_measuredAndRefunded() public {
        OpenVault vault = _vault(300, 500_000, 20, 1050e8, COUNT); // 9 x 26,250 = 236,250 notional on 21,000
        uint256 quarter = vault.balanceOf(alice) / 4;
        uint256 gross = quarter * vault.sharePrice() / 1e30;
        uint256 before = usdc.balanceOf(alice);
        vm.prank(alice);
        uint256 id = vault.withdraw(quarter, 0, new uint32[](0));
        assertGt(vault.totalHeld(), gross * 25 / 100, "the whole worst case held until measured");
        uint256 received = _drive(vault, alice, before);
        assertGt(vault.nextWithdrawalId(), id + 1, "measured: a refund record");
        uint256 closeFee = vault.closeFeeBps();
        emit log_named_uint("withdrawal worth", gross);
        emit log_named_uint("received", received);
        // Close fee and the simulator's taker fee on ~11.3x notional; the rest of the hold came back.
        assertGe(received, gross - gross * 12 * (closeFee + 5) / 10_000, "the real cost only");
    }
}
