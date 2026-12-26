// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Vm} from "forge-std/Vm.sol";

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {IOpenVault} from "../../src/interfaces/IOpenVault.sol";
import {TradingMode, VaultParams} from "../../src/types/VaultTypes.sol";
import {StrictRandomBase} from "../invariant/StrictRandomInvariants.t.sol";
import {PxStub} from "../invariant/StrictRandomSim.sol";

/// @notice Review 3, finding R3-1 (fixed): a stop step that landed between two calls of a measured closing round was
///         not seen by the settlement. `_settleCost` compared `closeSends` with the value the round recorded at its
///         LAST sending call, so a `_closeStep` (drawdown/overdue stop, `emergencyClose`) before that call was
///         invisible to it, and the positions hash only saw the stop's fills on markets the round had already walked.
///         Fills of the stop on markets the round walked afterwards changed the measured realised USD: buy-backs of
///         shorts made the leaver pay the whole hold instead of the fixed estimate. Now the round records `closeSends`
///         at its baseline and counts its own sending calls (CoreOrders.closeRound), so any other close or stop step in
///         the window, before or between its calls, keeps the fixed estimate. The PoCs are now `test_fixed_*`
///         regressions; the controls stay (a leader's stop, and a round with no stop that is still measured).
///         Runs on the random campaign's simulator (HyperCore's account value and realised USD, reduce-only).
contract R3StopInsideMeasuredRoundTest is StrictRandomBase {
    struct Case {
        bool drawdownStop;
        uint64 shortSize; // 1e8 x units per short (16 flat markets first, then 14 shorts)
        uint16 band; // closeSlippageBps
        uint32 exposure; // maxExposureBps
        uint64 risenPx; // raw oracle/mark of the shorted markets after the move (base 250_000 = 25 USD)
        bool viaBob; // the round's rest is sent by Bob's own processWithdrawal (the site's call), not a closeFor
        bool noStop; // control: nobody stops the vault; the round goes out call by call and is measured
        bool restingFill; // with noStop: a resting reduce-only buy of the leader's, placed before the baseline, fills
        // on a short the round has not walked yet
    }

    struct Outcome {
        uint256 cost;
        uint256 held;
        uint256 keep;
        uint256 gross;
    }

    OpenVault internal v;

    function _vault(Case memory c) internal returns (OpenVault created) {
        VaultParams memory params = _params(TradingMode.Strict);
        params.markets = perpList; // 32 listed perps
        if (c.restingFill) {
            // and the first listed spot pair
            uint32[] memory markets = new uint32[](NPERPS + 1);
            for (uint256 i = 0; i < NPERPS; i++) {
                markets[i] = perpList[i];
            }
            markets[NPERPS] = spotList[0];
            params.markets = markets;
        }
        params.maxDrawdownBps = 300; // the factory's floor: 3%
        params.closeSlippageBps = c.band;
        params.maxExposureBps = c.exposure;
        params.maxOrderNotionalBps = 10_000;
        created = _createVault(params);
        for (uint256 i = 0; i < NPERPS; i++) {
            CoreSimulatorLib.forcePerpLeverage(address(created), perpList[i], LEVERAGE);
        }
        vm.prank(alice);
        created.deposit(20_000e6, type(uint256).max);
        vm.prank(bob);
        created.deposit(20_000e6, type(uint256).max);
        _nextBlocks(_creditBlocks() + 2);
    }

    /// @dev 16 perps active and flat at the front of the active set (e.g. kept active by small resting orders of a
    ///      grid strategy; here opening IOCs below the mark that fill nothing), then 14 shorts.
    function _book(uint64 shortSize, uint256 flat) internal {
        vm.startPrank(leader);
        for (uint256 i = 0; i < flat; i++) {
            v.placeOrder(perpList[i], true, 24.8e8, 1e8, false, HLConstants.LIMIT_ORDER_TIF_IOC, 0);
        }
        for (uint256 i = 16; i < 30; i++) {
            v.placeOrder(perpList[i], false, 24.8e8, shortSize, false, HLConstants.LIMIT_ORDER_TIF_IOC, 0);
        }
        vm.stopPrank();
        _nextBlocks(2);
        for (uint256 i = 0; i < flat; i++) {
            assertEq(PrecompileLib.position(address(v), perpList[i]).szi, 0, "flat front market");
        }
        for (uint256 i = 16; i < 30; i++) {
            assertEq(PrecompileLib.position(address(v), perpList[i]).szi, -int64(shortSize / 1e6), "short open");
        }
        (uint32[] memory active,) = v.activeMarkets(0);
        assertEq(active.length, flat + 14);
        // Quiet account, early in an hour (a measured round must stay in its funding hour).
        _nextBlocks(_creditBlocks() + 2);
        vm.warp((block.timestamp / 1 hours + 1) * 1 hours + 60);
    }

    function _sight() internal {
        vm.prank(stranger);
        v.triggerEmergency(0, new uint32[](0), new uint32[](0), new uint64[](0));
    }

    /// @dev Alice withdraws half her shares; her round (30 active markets: several calls) takes the measurement and its
    ///      first call looks at the 16 flat markets (nothing to send). Then the vault is stopped (by the drawdown rule,
    ///      or by the leader), `emergencyClose` buys back 8 shorts the round has not walked yet, and once those fills
    ///      have landed the round's next call walks on and sends Alice's closes of the last 6 shorts.
    function _scenario(Case memory c) internal returns (Outcome memory o) {
        v = _vault(c);
        // With a resting fill: 15 flat markets, 14 shorts and a token (30 active).
        _book(c.shortSize, c.restingFill ? 15 : 16);
        if (c.restingFill) {
            // The leader buys 40 tokens (1,000 USD) and leaves a buy of 4 more resting under the spot price; then the
            // account goes quiet again, early in an hour.
            vm.prank(leader);
            v.moveUsdc(2000e6, false);
            _nextBlocks(2);
            vm.startPrank(leader);
            v.placeOrder(spotList[0], true, 25.2e8, 40e8, false, HLConstants.LIMIT_ORDER_TIF_IOC, 0);
            v.placeOrder(spotList[0], true, 24.8e8, 4e8, false, HLConstants.LIMIT_ORDER_TIF_GTC, 777);
            vm.stopPrank();
            _nextBlocks(_creditBlocks() + 2);
            assertEq(PrecompileLib.spotBalance(address(v), FIRST_SPOT).total, 40e8, "40 tokens bought");
            vm.warp((block.timestamp / 1 hours + 1) * 1 hours + 60);
        }
        uint256 t0 = block.timestamp;
        if (c.drawdownStop) {
            // The shorted markets rise: the share price falls past the 3% limit; first sighting.
            for (uint256 i = 16; i < 30; i++) {
                PxStub(HLConstants.ORACLE_PX_PRECOMPILE_ADDRESS).set(perpList[i], c.risenPx);
                CoreSimulatorLib.setMarkPx(perpList[i], c.risenPx);
            }
            _sight();
            assertGt(v.drawdownSeenAt(), 0, "drawdown seen");
        }

        uint256 shares = v.balanceOf(alice) / 2;
        uint256 next = v.nextWithdrawalId();
        vm.recordLogs();
        vm.prank(alice);
        uint256 id = v.withdraw(shares, 0, new uint32[](0));
        o.gross = _withdrawnGross(vm.getRecordedLogs());
        assertEq(id, next);
        o.held = v.closeCost(id).held;
        o.keep = v.closeCost(id).keep;
        assertGt(o.held, 0, "worst case held back");

        // The account goes quiet; anyone's call takes the baseline and walks the first 16 (flat) markets.
        _nextBlocks(_creditBlocks() + 2);
        vm.prank(stranger);
        v.closeFor(id, new uint32[](0));
        assertEq(v.measuring(), id + 1, "Alice's round holds the measurement");
        assertEq(v.closeCost(id).sentBlock, type(uint64).max - 2, "SENDING: measured over its calls");
        (uint32 walked,) = v.closedInRound(id, perpList[c.restingFill ? 14 : 15]);
        assertEq(walked, 1, "front markets walked");
        (walked,) = v.closedInRound(id, perpList[17]);
        assertEq(walked, 0, "shorts not walked yet");
        uint256 bobId;
        if (c.viaBob) {
            // Bob leaves too; his round waits behind Alice's (one measurement, one partly sent round at a time).
            uint256 bobShares = v.balanceOf(bob) / 2;
            vm.prank(bob);
            bobId = v.withdraw(bobShares, 0, new uint32[](0));
            assertEq(v.closeCost(bobId).sentBlock, type(uint64).max - 1, "Bob's round waits (PENDING)");
        }

        bool out;
        if (c.noStop) {
            // Control: the round goes on call by call (8 orders, then the last 6), nothing else in the window.
            if (c.restingFill) {
                // The spot price drops through the resting buy, which fills before the round walks the token.
                CoreSimulatorLib.setSpotPx(uint32(FIRST_SPOT), 24.7e6);
                _nextBlocks(1);
                assertEq(PrecompileLib.spotBalance(address(v), FIRST_SPOT).total, 44e8, "the resting buy filled");
            }
            for (uint256 k = 0; k < 4 && !out; k++) {
                _nextBlocks(1);
                vm.prank(stranger);
                v.closeFor(id, new uint32[](0));
                (, out) = v.closedInRound(id, perpList[0]);
            }
            assertTrue(out, "round out");
            // A window whose positions do not match waits `coreCreditBlocks` for orders still on their way.
            _nextBlocks(c.restingFill ? _creditBlocks() + 2 : 2);
        } else {
            if (c.drawdownStop) {
                // Sightings at most PRICE_CONFIRM_DELAY / 4 apart; the one at +10 min stops the vault.
                for (uint256 k = 1; k <= 4; k++) {
                    vm.warp(t0 + k * 150);
                    _sight();
                }
                assertTrue(v.emergency(), "drawdown stop");
            } else {
                _stop(v);
            }
            // The stop's first step looked at the 16 flat markets only; the next step (anyone) buys back 8 shorts.
            vm.prank(stranger);
            v.emergencyClose(new uint32[](0));
            _nextBlocks(2);
            for (uint256 i = 16; i < 24; i++) {
                assertEq(PrecompileLib.position(address(v), perpList[i]).szi, 0, "bought back by the stop");
            }

            // The round goes on (anyone's closeFor, or Bob's site processing his own withdrawal, which settles Bob's
            // hold and is redirected to Alice's partly sent round): those 8 are flat now, Alice's slices of the last 6
            // go out.
            if (c.viaBob) {
                vm.prank(bob);
                v.processWithdrawal(bobId, new uint32[](0));
                assertEq(v.closeCost(bobId).held, 0, "Bob's hold settled (stop: fixed estimate)");
            } else {
                vm.prank(stranger);
                v.closeFor(id, new uint32[](0));
            }
            (, out) = v.closedInRound(id, perpList[0]);
            assertTrue(out, "round out");
            _nextBlocks(2);
        }

        vm.recordLogs();
        vm.prank(stranger);
        v.processWithdrawal(id, new uint32[](0));
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bool settled;
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].emitter != address(v) || logs[i].topics[0] != IOpenVault.CloseCostSettled.selector) continue;
            (o.cost,,) = abi.decode(logs[i].data, (uint256, uint256, uint256));
            settled = true;
        }
        assertTrue(settled, "settled");
        emit log_named_uint("withdrawal worth (gross)", o.gross);
        emit log_named_uint("held back (worst case)", o.held);
        emit log_named_uint("fixed estimate for a spoiled window", o.keep);
        emit log_named_uint("charged", o.cost);
    }

    function _withdrawnGross(Vm.Log[] memory logs) internal view returns (uint256 gross) {
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].emitter != address(v) || logs[i].topics[0] != IOpenVault.Withdrawn.selector) continue;
            (, uint256 assets,, uint256 charged,) =
                abi.decode(logs[i].data, (uint256, uint256, uint256, uint256, uint256));
            gross = assets + charged;
        }
    }

    /// @notice Was the PoC: a drawdown stop lands inside Alice's measured round; the settlement measured and booked the
    ///         stop's buy-backs (~9,200 USD of realised USD that left the perp account) as her closing cost, the whole
    ///         hold (about 80 USD). Now the stop step between her calls leaves `closeSends` ahead of her round's count:
    ///         the fixed estimate, as for any window a stop spoils.
    function test_fixed_R3_1_drawdownStopInsideTheRound_fixedEstimate() public {
        Outcome memory o = _scenario(Case(true, 40e8, 200, 30_000, 287_500, false, false, false));
        assertLt(o.keep, o.held);
        assertEq(o.cost, o.keep, "spoiled by the stop: the fixed estimate, not the whole hold");
    }

    /// @notice The same with a leveraged book (14 shorts of 10,000 USD, ~3.4x the NAV, no exposure cap) and the widest
    ///         band (3%): the hold is ~11% of what Alice's withdrawal is worth; she was charged all of it. Now she pays
    ///         the fixed estimate, at most 5% of the withdrawal.
    function test_fixed_R3_1_leveragedBook_fixedEstimateCapped() public {
        Outcome memory o = _scenario(Case(true, 400e8, 300, 500_000, 253_000, false, false, false));
        assertGt(o.held * 100, o.gross * 10, "the hold is over 10% of the withdrawal");
        assertEq(o.cost, o.keep, "the fixed estimate");
        assertLe(o.cost * 100, o.gross * 5, "at most 5% of the withdrawal");
    }

    /// @notice Control: the same sequence with the leader's stop (which also counts as leader activity,
    ///         `lastOrderBlock`) keeps the fixed estimate.
    function test_R3_1_control_leaderStopKeepsTheFixedEstimate() public {
        Outcome memory o = _scenario(Case(false, 40e8, 200, 30_000, 250_000, false, false, false));
        assertLt(o.keep, o.held);
        assertEq(o.cost, o.keep, "spoiled window: the fixed estimate");
    }

    /// @notice Was a PoC: the site's own flow (Bob's page sends processWithdrawal for his withdrawal, which settles
    ///         Bob's hold and then goes on with Alice's partly sent round) sent the rest of Alice's round after the
    ///         stop's fills, and her settlement charged the whole hold. Now: the fixed estimate.
    function test_fixed_R3_1_honestFlow_anotherLeaversProcessWithdrawalCompletesTheRound() public {
        Outcome memory o = _scenario(Case(true, 40e8, 200, 30_000, 287_500, true, false, false));
        assertEq(o.cost, o.keep, "the fixed estimate");
    }

    /// @notice Control: with no stop the same round, sent over three calls (16 flat markets looked at, 8 closes, the
    ///         last 6), is measured: its own sending calls are counted, so the window stays clean and Alice pays what
    ///         her 14 closes cost (the simulator's fee at the mark), far below the fixed estimate.
    function test_R3_1_control_noStop_roundOverThreeCallsStillMeasured() public {
        Outcome memory o = _scenario(Case(false, 40e8, 200, 30_000, 250_000, false, true, false));
        assertLt(o.cost, o.keep, "measured, below the fixed estimate");
        assertGt(o.cost, 0, "the closes' fees");
    }

    /// @notice Found by the bounded deep campaign while fixing review 3 (predates it): a resting order of the
    ///         leader's, placed before the baseline, that fills after it on a market the round has not walked yet was
    ///         absorbed into the positions the round expected (each walk hashed what the market held then), while its
    ///         USD moved the measured realised USD: the leaver paid for the leader's fill (here a buy-back of 1 unit,
    ///         ~25 USD, up to the whole hold). The round now starts from the hash of every position at the baseline
    ///         and each walk swaps what it reads for what its order leaves, so the fill shows at the settlement and
    ///         the window keeps the fixed estimate.
    function test_fixed_restingFillBeforeTheWalk_keepsTheFixedEstimate() public {
        Outcome memory o = _scenario(Case(false, 40e8, 200, 30_000, 250_000, false, true, true));
        assertEq(o.cost, o.keep, "the fill spoiled the window: the fixed estimate");
    }
}
