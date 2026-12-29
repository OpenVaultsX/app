// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {IOpenVault} from "../../src/interfaces/IOpenVault.sol";
import {ManyMarketsGasBase} from "../utils/ManyMarketsGasBase.sol";

/// @notice Regression for audit M-9 (issue #1), rule since the list caps were removed (docs/design/NO_LIST_CAPS.md):
///         a strict vault closed every listed market in one transaction, and 14-16 markets did not fit a small
///         HyperEVM block (3M gas, knowledge W9). The fix was a cap of 6 markets (`MAX_MARKETS`); now the list has no
///         cap, the walks read only the markets the vault holds (the active set) and a closing round or a stop step
///         takes at most CLOSES_PER_CALL markets per call, anyone sending the next. Since 2026-12-25 a strict vault
///         holds at most MAX_ACTIVE (30) assets at once. This vault lists 67 markets (50 perps, 10 spot pairs, a perp
///         on each of 7 HIP-3 dexes) and holds the most it may: 22 perp positions and 8 spot balances (and, in a
///         variant, 25 and 5), with every held perp's mark 0.4% off its oracle so deposits and withdrawals value them
///         at the worse side (`CoreValuation.markSkew`), USDC on all 7 HIP-3 dexes (8 perp dexes in every NAV read,
///         review 2) and a queue of 10 withdrawals waiting to be paid when Alice leaves, so the calls that pay on the
///         side pay as many as they may (review 2). Every call (deposit, withdrawal, `processWithdrawal`, `closeFor`,
///         the stop, `emergencyClose`) must stay within 2.5M of the 3M block.
/// @dev Chain gas estimated as in ManyMarketsGasBase.
contract M9MarketsFitASmallBlockTest is ManyMarketsGasBase {
    /// @dev Withdrawals waiting to be paid when Alice leaves.
    uint256 internal constant QUEUED = 10;
    /// @dev CLOSES_PER_CALL as a uint32, for the scenario with that many perps holding.
    uint32 internal constant CLOSES_PER_CALL_ = 8;
    /// @dev CoreOrders.MARKETS_PER_CALL (internal): most markets one call of a round or a stop step looks at.
    uint256 internal constant MARKETS_PER_CALL = 16;

    function setUp() public override {
        super.setUp();
        _queue(QUEUED);
    }

    /// @dev `count` holders deposit 1,000 USDC each and later withdraw about 15 USDC each (slices under the exchange
    ///      minimum: no close, no hold) while HyperCore has nothing free to send, so they wait; then their USDC is on
    ///      HyperEVM, unpaid until the next call that pays on the side.
    function _queue(uint256 count) internal {
        _queueWithdrawals(count);
        deal(address(usdc), address(vault), vault.totalOwed());
        assertEq(vault.payHead(), 0, "every queued withdrawal waits");
        assertEq(vault.totalHeld(), 0, "none closes");
        _nextBlocks(_creditBlocks() + 1);
    }

    /*//////////////////////////////////////////////////////////////
                                 Tests
    //////////////////////////////////////////////////////////////*/

    /// @notice A deposit reads the NAV (22 positions on the main dex, 7 HIP-3 dexes, 8 tokens) and the position, mark
    ///         and oracle of the 22 held perps (the worse side of each), and pays 3 queued withdrawals on the side.
    function test_fixed_depositFitsWithManyMarketsHeld() public {
        _call("deposit", bob, abi.encodeWithSignature("deposit(uint256,uint256)", 1000e6, type(uint256).max));
        assertEq(vault.payHead(), 3, "three paid on the side");
    }

    /// @notice Alice's whole exit closes her share of 22 perps and 8 tokens. The withdrawal itself sends none of the
    ///         round (it needs more than one call; this call's NAV and worse-side walks already read all 30) and pays 3
    ///         queued withdrawals on the side; once its funds request has landed, `closeFor` and `processWithdrawal`
    ///         send CLOSES_PER_CALL markets each (each call within the budget), no market twice, the whole round
    ///         measured as one (review 2); the call after it settles the measured cost and she is paid in full.
    function test_fixed_chunkedWithdrawalFitsAndIsPaid() public {
        _chunkedWithdrawal(OPEN_PERPS + HELD_SPOTS, vault.balanceOf(alice), 4);
    }

    /// @notice The other splits of MAX_ACTIVE: 25 perps and 5 tokens, 27 and 3 (RA-6: a chunk of this shape was
    ///         estimated at 3.07M when a call walked on past its 8th order through every market left, with a storage
    ///         mark per market), 30 perps and no token. Deposit, the chunked withdrawal and the chunked stop all within
    ///         the budget.
    function test_fixed_variant25PerpsAnd5TokensFits() public {
        _variant(25, 5);
    }

    function test_fixed_variant27PerpsAnd3TokensFits() public {
        _variant(27, 3);
    }

    function test_fixed_variant30PerpsFits() public {
        _variant(30, 0);
    }

    function _variant(uint32 openPerps, uint32 heldSpots) internal {
        vault = _build(openPerps, heldSpots);
        _queue(QUEUED);
        _call("deposit", bob, abi.encodeWithSignature("deposit(uint256,uint256)", 1000e6, type(uint256).max));
        _nextBlocks(_creditBlocks() + 1);
        _chunkedWithdrawal(30, vault.balanceOf(alice), 4);
        _chunkedStop(30);
    }

    /// @notice RA-6, the worst chunk: 27 perps and 3 tokens held, every other perp so small (20 USD) that half of
    ///         Alice's shares close a slice of it under the exchange minimum. Each call reads such a market in full
    ///         (position, asset info, mark, oracle) and sends nothing for it, so before RA-6 the walk went through
    ///         every market left and wrote a mark for each. Now a call stops at its 8th order or after looking at
    ///         MARKETS_PER_CALL markets: 15 looks (8 orders), 14 looks (8 orders), the last token; the round is
    ///         measured as one and every call stays within the budget.
    function test_fixed_slicesUnderTheMinimumCostLooksNotCalls() public {
        mixedSizes = true;
        vault = _build(27, 3);
        _queue(QUEUED);
        _chunkedWithdrawal(30, vault.balanceOf(alice) / 2, 3);
        _chunkedStop(30);
    }

    /// @notice MAX_ACTIVE: with 30 assets active, an order that would make a 31st active (a perp opening or a token
    ///         bought) reverts `TooManyOpen(30)`; orders on active markets and reduce-only orders go through.
    function test_fixed_thirtyFirstAssetRefused() public {
        assertEq(vault.MAX_ACTIVE(), 30);
        CoreSimulatorLib.setMarkPx(perps[OPEN_PERPS], HYPE_ORACLE_RAW);
        vm.startPrank(leader);
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.TooManyOpen.selector, 30));
        vault.placeOrder(perps[OPEN_PERPS], true, LIMIT_PX, 1e8, false, 3, 0);
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.TooManyOpen.selector, 30));
        vault.placeOrder(10_000 + FIRST_SPOT + HELD_SPOTS, true, LIMIT_PX, 1e8, false, 3, 0);
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.TooManyOpen.selector, 30));
        vault.trackSpot(FIRST_SPOT + HELD_SPOTS, FIRST_SPOT + HELD_SPOTS);
        // Reduce-only on an inactive market opens nothing; more on an active one adds no asset.
        // (Priced above the mark: the simulator does not hold reduce-only orders to the position, HyperCore does.)
        vault.placeOrder(perps[OPEN_PERPS], false, 2520e6, 1e8, true, 3, 0);
        vault.placeOrder(perps[0], true, LIMIT_PX, 1e8, false, 3, 0);
        vm.stopPrank();
        (uint32[] memory active,) = vault.activeMarkets(0);
        assertEq(active.length + _trackedSpots(vault).length, 30);
    }

    /// @dev Alice's exit of `shares` from a vault holding `held` assets, in `expectedCalls` chunks (at most
    ///         CLOSES_PER_CALL orders and MARKETS_PER_CALL markets each), each call within the budget.
    function _chunkedWithdrawal(uint256 held, uint256 shares, uint256 expectedCalls) internal {
        uint256 nextId = vault.nextWithdrawalId();
        bytes memory ret = _call("withdrawal", alice, abi.encodeCall(vault.withdraw, (shares, 0, new uint32[](0))));
        uint256 id = abi.decode(ret, (uint256));
        assertEq(_closedCount(id, 1), 0, "the withdrawal sent no close itself");
        assertEq(vault.nextWithdrawalId(), nextId + 1);
        assertGt(vault.totalHeld(), 0, "the worst case held until measured");
        // The round takes the measurement once the withdrawal's own funds request has landed.
        _nextBlocks(_creditBlocks() + 1);
        uint256 calls;
        uint32[] memory none = new uint32[](0);
        // The round, alternating the two entry points anyone can use.
        while (_closedCount(id, 1) < held) {
            uint256 before = _closedCount(id, 1);
            if (calls % 2 == 0) _call("closeFor", keeper, abi.encodeCall(vault.closeFor, (id, none)));
            else _call("processWithdrawal", keeper, abi.encodeCall(vault.processWithdrawal, (id, none)));
            calls++;
            assertGt(_closedCount(id, 1), before, "every call walks on");
            assertLe(_closedCount(id, 1) - before, MARKETS_PER_CALL, "at most MARKETS_PER_CALL per call");
            assertLe(calls, 20, "round ends");
        }
        assertEq(calls, expectedCalls, "calls of the round");
        (, bool roundDone) = vault.closedInRound(id, perps[0]);
        assertTrue(roundDone, "round gone out in full");
        assertGe(vault.payHead(), 6, "queued withdrawals paid on the side meanwhile");

        // The next block settles the round's cost, measured over all its calls.
        _nextBlocks(1);
        _call("processWithdrawal, settles", keeper, abi.encodeCall(vault.processWithdrawal, (id, none)));
        assertEq(vault.totalHeld(), 0, "measured and settled");
        assertEq(vault.nextWithdrawalId(), nextId + 2, "what the closes did not cost is refunded");
        assertTrue(_processUntilPaid(vault, id, none, 12), "paid in full");
        emit log_named_uint("worst call, chain gas (estimate)", worst);
    }

    /// @notice A vault holding exactly CLOSES_PER_CALL markets (perps and two tokens) of the 67 it lists: the
    ///         withdrawal sends its whole round in the same call, within the budget, so its closing cost is measured
    ///         (the hold is settled to the measured cost, the rest refunded).
    function test_fixed_roundThatFitsOneCallGoesOutWithTheWithdrawalAndIsMeasured() public {
        uint32 n = uint32(vault.CLOSES_PER_CALL());
        OpenVault small = _build(n - 2, 2);
        vault = small;
        _queue(QUEUED);
        uint256 shares = small.balanceOf(alice);
        uint256 nextId = small.nextWithdrawalId();
        bytes memory ret =
            _call("withdrawal, one-call round", alice, abi.encodeCall(small.withdraw, (shares, 0, new uint32[](0))));
        uint256 id = abi.decode(ret, (uint256));
        assertEq(_closedCount(id, 1), n, "every held market closed in the withdrawal");
        (, bool roundDone) = small.closedInRound(id, perps[0]);
        assertTrue(roundDone, "round done in one call");
        assertGt(small.totalHeld(), 0, "worst case held until measured");
        _nextBlocks(2);
        _call("processWithdrawal, settles", keeper, abi.encodeCall(small.processWithdrawal, (id, new uint32[](0))));
        assertEq(small.totalHeld(), 0, "measured and settled");
        assertEq(small.nextWithdrawalId(), nextId + 2, "what the closes did not cost is refunded");
        emit log_named_uint("worst call, chain gas (estimate)", worst);
    }

    /// @notice Review H-3: flat markets send no order, so a vault holding MAX_ACTIVE (30) active assets of which only
    ///         8 perps hold a position (14 perps active but flat, e.g. kept by resting orders, and 8 tokens): the
    ///         withdrawal (whose own walks read all 30) sends none of it, the first call sends every perp close and
    ///         stops at its 8th order, the next looks at MARKETS_PER_CALL markets (the 14 flat perps, 2 tokens), the
    ///         last sells the other 6 tokens, and the round is measured as one. Every call within the budget.
    function test_fixed_flatActivesDoNotPushTheRoundOut_measured() public {
        vault = _build(CLOSES_PER_CALL_, HELD_SPOTS);
        _queue(QUEUED);
        vm.startPrank(leader);
        for (uint32 i = CLOSES_PER_CALL_; i < OPEN_PERPS; i++) {
            CoreSimulatorLib.setMarkPx(perps[i], HYPE_ORACLE_RAW);
            vault.placeOrder(perps[i], true, 2480e6, 1e8, false, 3, 0);
        }
        vm.stopPrank();
        _nextBlocks(_creditBlocks() + 1);
        (uint32[] memory active,) = vault.activeMarkets(0);
        assertEq(active.length + _trackedSpots(vault).length, 30, "MAX_ACTIVE active, 8 perps holding");

        uint256 shares = vault.balanceOf(alice);
        uint256 nextId = vault.nextWithdrawalId();
        bytes memory ret = _call(
            "withdrawal, 8 of 22 perps holding", alice, abi.encodeCall(vault.withdraw, (shares, 0, new uint32[](0)))
        );
        uint256 id = abi.decode(ret, (uint256));
        assertEq(_closedCount(id, 1), 0, "the withdrawal sent no close itself");
        assertGt(vault.totalHeld(), 0, "held until measured, not kept");
        _nextBlocks(_creditBlocks() + 1);
        uint32[] memory none = new uint32[](0);
        _call("closeFor, every perp close", keeper, abi.encodeCall(vault.closeFor, (id, none)));
        assertEq(_closedCount(id, 1), CLOSES_PER_CALL_, "stops at its 8th order");
        _call("closeFor, the flat perps", keeper, abi.encodeCall(vault.closeFor, (id, none)));
        assertEq(_closedCount(id, 1), CLOSES_PER_CALL_ + MARKETS_PER_CALL, "looks at MARKETS_PER_CALL markets");
        for (uint256 i = 0; i < OPEN_PERPS; i++) {
            (uint32 round,) = vault.closedInRound(id, perps[i]);
            assertEq(round, 1, "every perp walked");
        }
        _call("closeFor, the tokens", keeper, abi.encodeCall(vault.closeFor, (id, none)));
        (, bool roundDone) = vault.closedInRound(id, perps[0]);
        assertTrue(roundDone);
        _nextBlocks(1);
        _call("processWithdrawal, settles", keeper, abi.encodeCall(vault.processWithdrawal, (id, none)));
        assertEq(vault.totalHeld(), 0, "measured and settled");
        assertEq(vault.nextWithdrawalId(), nextId + 2, "measured: a refund record");
        emit log_named_uint("worst call, chain gas (estimate)", worst);
    }

    /// @notice The stop takes CLOSES_PER_CALL markets; `emergencyClose` takes the next ones in the same minute until
    ///         every one went out (then `NotReady`); a minute later the next step starts over.
    function test_fixed_chunkedStopFits() public {
        _chunkedStop(OPEN_PERPS + HELD_SPOTS);
    }

    /// @dev The stop of a vault holding `held` assets, then the next step a minute later, each call within the budget.
    function _chunkedStop(uint256 held) internal {
        bytes memory none = abi.encode(new uint32[](0));
        _call(
            "stop",
            leader,
            abi.encodeCall(vault.triggerEmergency, (0, new uint32[](0), new uint32[](0), new uint64[](0)))
        );
        uint256 calls = 1;
        while (_steppedCount() < held) {
            _call("emergencyClose", keeper, abi.encodePacked(vault.emergencyClose.selector, none));
            calls++;
            assertLe(calls, 20, "step ends");
        }
        uint256 n = vault.CLOSES_PER_CALL();
        assertEq(calls, (held + n - 1) / n, "CLOSES_PER_CALL markets per call");
        vm.expectPartialRevert(IOpenVault.NotReady.selector);
        vault.emergencyClose(new uint32[](0));

        // A minute later, as if nothing filled, the next step goes over all of them again in as many calls.
        vm.warp(block.timestamp + vault.EMERGENCY_STEP_DELAY());
        for (uint256 i = 0; i < calls; i++) {
            _call("emergencyClose, next step", keeper, abi.encodePacked(vault.emergencyClose.selector, none));
        }
        emit log_named_uint("worst call, chain gas (estimate)", worst);
    }

    /*//////////////////////////////////////////////////////////////
                                Helpers
    //////////////////////////////////////////////////////////////*/

    /// @dev Markets marked closed for withdrawal `id` in `round` (perps by asset id, tokens by 10000 + spot index).
    function _closedCount(uint256 id, uint32 round) internal view returns (uint256 count) {
        for (uint256 i = 0; i < listed.length; i++) {
            (uint32 last,) = vault.closedInRound(id, listed[i]);
            if (last == round) count++;
        }
    }

    /// @dev Markets the current stop step has taken (closed within EMERGENCY_STEP_DELAY).
    function _steppedCount() internal view returns (uint256 count) {
        for (uint256 i = 0; i < listed.length; i++) {
            uint64 at = vault.emergencyClosedAt(listed[i]);
            if (at != 0 && block.timestamp < at + vault.EMERGENCY_STEP_DELAY()) count++;
        }
    }
}
