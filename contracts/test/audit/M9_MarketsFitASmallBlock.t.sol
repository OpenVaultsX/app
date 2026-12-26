// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {VmSafe} from "forge-std/Vm.sol";

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {IOpenVault} from "../../src/interfaces/IOpenVault.sol";
import {TradingMode, VaultParams} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @dev Oracle price precompile (0x807) answering from its own storage: a real call, so the gas measurement below
///      records and prices each oracle read (a `vm.mockCall` would hide it).
contract OracleStub {
    mapping(uint32 perp => uint64) internal _px;

    function set(uint32 perp, uint64 px) external {
        _px[perp] = px;
    }

    fallback(bytes calldata data) external returns (bytes memory) {
        return abi.encode(_px[abi.decode(data, (uint32))]);
    }
}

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
/// @dev The simulator's gas is not the chain's: its CoreWriter keeps a queue in storage (~290k an action against the
///      ~25k a real one burns, W9) and its precompiles are contract calls priced unlike the real ones (2000 + 65 per
///      byte of input and output, knowledge P1/W9). So each call is measured three times from the same state: once to
///      record every precompile read and CoreWriter action it makes, once with those reads answered by mocks of the
///      same results and the CoreWriter mocked out (what is left is the EVM work: storage, memory, library calls,
///      and a cold call per mocked read), and once for real to go on with the scenario. The chain estimate is the
///      second run plus the real price of each read (2000 + 65 per byte in and out; a read that fails burns the 30k
///      it is given, knowledge P3), CW_GAS per CoreWriter action, CDW_GAS per USDC credit through the
///      CoreDepositWallet, USDC_PROXY_GAS more per USDC transfer than the mock token costs, and the transaction's
///      base cost.
contract M9MarketsFitASmallBlockTest is VaultTestBase {
    /// @dev Estimated chain gas a call may use: 2.5M of a 3M small block (knowledge W9).
    uint256 internal constant CHAIN_BUDGET = 2_500_000;
    /// @dev A CoreWriter action on chain: ~25k burned (W9) plus the RawAction event, rounded up.
    uint256 internal constant CW_GAS = 30_000;
    /// @dev A USDC credit through Circle's CoreDepositWallet: its token transfer and its own CoreWriter action.
    uint256 internal constant CDW_GAS = 80_000;
    /// @dev What a transfer of Circle's proxied USDC costs beyond the mock token's (each payment ~50-70k, see
    ///      OpenVaultBase.MAX_PER_CALL), rounded up.
    uint256 internal constant USDC_PROXY_GAS = 40_000;
    /// @dev Gas a precompile read that fails burns: all it is given (CoreValuation.PRECOMPILE_GAS).
    uint256 internal constant FAILED_READ_GAS = 30_000;

    uint32 internal constant PERPS = 50;
    uint32 internal constant SPOTS = 10;
    /// @dev HIP-3 dexes 1-7 (those the simulator knows), one listed perp each, USDC moved to every one.
    uint32 internal constant HIP3_DEXES = 7;
    /// @dev Withdrawals waiting to be paid when Alice leaves.
    uint256 internal constant QUEUED = 10;
    /// @dev Held in the main scenario: 22 perps and 8 tokens, MAX_ACTIVE together.
    uint32 internal constant OPEN_PERPS = 22;
    uint32 internal constant HELD_SPOTS = 8;
    /// @dev CLOSES_PER_CALL as a uint32, for the scenario with that many perps holding.
    uint32 internal constant CLOSES_PER_CALL_ = 8;
    /// @dev CoreOrders.MARKETS_PER_CALL (internal): most markets one call of a round or a stop step looks at.
    uint256 internal constant MARKETS_PER_CALL = 16;
    /// @dev Size of the "small" perps of `_build` when `smallSize` is set (1e8 × units): 0.8 units, 20 USD.
    uint64 internal constant SMALL_SIZE = 0.8e8;
    /// @dev Marks of the held perps: 0.4% under the 25 USD oracle (under, not over: the simulator's unsigned account
    ///      value underflows once unrealised gains are moved out, which HyperCore's does not).
    uint64 internal constant MARK_RAW = 249_000;
    uint32 internal constant FIRST_SPOT = 300;
    uint64 internal constant LIMIT_PX = 2525e6;

    OpenVault internal vault;
    uint32[] internal perps;
    uint32[] internal listed;
    uint256 internal worst;
    /// @dev When set, `_build` opens every odd-numbered perp at SMALL_SIZE (a partial withdrawal's slice of it is
    ///      under the exchange minimum: looked at, read in full, no order).
    bool internal mixedSizes;

    function setUp() public override {
        super.setUp();
        PrecompileLib.PerpAssetInfo memory info = PrecompileLib.PerpAssetInfo({
            coin: "TEST", marginTableId: 52, szDecimals: 2, maxLeverage: 10, onlyIsolated: false
        });
        for (uint32 i = 0; i < PERPS; i++) {
            uint32 perp = HYPE_PERP + i;
            if (i > 0) hyperCore.registerPerpAssetInfo(perp, info);
            perps.push(perp);
            listed.push(perp);
        }
        for (uint32 i = 0; i < SPOTS; i++) {
            uint64 index = FIRST_SPOT + i;
            uint64[] memory spots = new uint64[](1);
            spots[0] = index;
            hyperCore.registerTokenInfo(
                index,
                PrecompileLib.TokenInfo({
                    name: "TOKEN",
                    spots: spots,
                    deployerTradingFeeShare: 0,
                    deployer: address(0),
                    evmContract: address(0),
                    szDecimals: 2,
                    weiDecimals: 8,
                    evmExtraWeiDecimals: 0
                })
            );
            hyperCore.registerSpotInfo(
                uint32(index), PrecompileLib.SpotInfo({name: "TOKEN", tokens: [index, uint64(0)]})
            );
            CoreSimulatorLib.setSpotPx(uint32(index), 25e6);
            _allowSpot(index);
            listed.push(10_000 + FIRST_SPOT + i);
        }
        for (uint32 dex = 1; dex <= HIP3_DEXES; dex++) {
            vm.prank(owner);
            factory.setHip3Dex(dex, true);
            listed.push(100_000 + dex * 10_000);
        }
        _mockOracles();
        vault = _build(OPEN_PERPS, HELD_SPOTS);
        _queue(QUEUED);
    }

    /// @dev A strict vault listing all 67 markets, with Alice's 20,000 USDC, holding `openPerps` perp positions of
    ///      ~1,000 USD at 5x (opened through the vault's own orders), `heldSpots` tokens worth ~1,000 USD each
    ///      (bought through the vault, then set on the account) and 10 USDC on each HIP-3 dex.
    function _build(uint32 openPerps, uint32 heldSpots) internal returns (OpenVault v) {
        VaultParams memory params = _params(TradingMode.Strict);
        params.markets = listed;
        vm.prank(leader);
        uint256 gas = gasleft();
        v = OpenVault(payable(factory.createVault{value: CREATION_FEE}(params, SEED)));
        emit log_named_uint("creation listing 67 markets, gas (simulator)", gas - gasleft());
        _nextBlocks(1);
        v.activate();
        _approveVault(v, alice);
        _approveVault(v, bob);
        _nextBlocks(2);
        assertEq(_markets(v).length, PERPS + SPOTS + HIP3_DEXES, "67 listed");

        _deposit(v, alice, 20_000e6);
        for (uint32 i = 0; i < openPerps; i++) {
            CoreSimulatorLib.setMarkPx(perps[i], HYPE_ORACLE_RAW);
            CoreSimulatorLib.forcePerpLeverage(address(v), perps[i], 5);
            vm.prank(leader);
            v.placeOrder(perps[i], true, LIMIT_PX, _sizeOf(i), false, 3, 0);
        }
        for (uint32 i = 0; i < heldSpots; i++) {
            vm.prank(leader);
            v.placeOrder(10_000 + FIRST_SPOT + i, true, LIMIT_PX, 1e8, false, 3, 0);
        }
        for (uint32 dex = 1; dex <= HIP3_DEXES; dex++) {
            vm.prank(leader);
            v.moveDexUsdc(dex, 10e6, true);
        }
        _nextBlocks(2);
        for (uint32 i = 0; i < heldSpots; i++) {
            CoreSimulatorLib.forceSpotBalance(address(v), FIRST_SPOT + i, 40e8);
        }
        // The marks stand off the oracle: deposits and withdrawals take the worse side of each held perp.
        for (uint32 i = 0; i < openPerps; i++) {
            CoreSimulatorLib.setMarkPx(perps[i], MARK_RAW);
        }
        _nextBlocks(_creditBlocks() + 1);

        (uint32[] memory active,) = v.activeMarkets(0);
        assertEq(active.length, openPerps, "active perps");
        assertEq(_trackedSpots(v).length, heldSpots, "active spot tokens");
        assertEq(_perpDexes(v).length, 1 + HIP3_DEXES, "the main dex and every HIP-3 dex in each NAV read");
        for (uint32 i = 0; i < openPerps; i++) {
            assertEq(PrecompileLib.position(address(v), perps[i]).szi, int64(_sizeOf(i) / 1e6), "position open");
        }
    }

    /// @dev Order size of the `i`-th perp `_build` opens (1e8 × units).
    function _sizeOf(uint32 i) internal view returns (uint64) {
        return mixedSizes && i % 2 == 1 ? SMALL_SIZE : 40e8;
    }

    /// @dev `count` holders deposit 1,000 USDC each and later withdraw about 15 USDC each (slices under the exchange
    ///      minimum: no close, no hold) while HyperCore has nothing free to send, so they wait; then their USDC is on
    ///      HyperEVM, unpaid until the next call that pays on the side.
    function _queue(uint256 count) internal {
        address[] memory holders = new address[](count);
        for (uint256 i = 0; i < count; i++) {
            holders[i] = address(uint160(0xC0DE00 + i));
            _fund(holders[i], 1000e6);
            _approveVault(vault, holders[i]);
            vm.prank(holders[i]);
            vault.deposit(1000e6, type(uint256).max);
        }
        _nextBlocks(_creditBlocks() + 1);
        vm.mockCall(HLConstants.WITHDRAWABLE_PRECOMPILE_ADDRESS, abi.encode(address(vault)), abi.encode(uint64(0)));
        deal(address(usdc), address(vault), 0);
        for (uint256 i = 0; i < count; i++) {
            uint256 shares = 15e6 * 1e30 / vault.sharePrice();
            vm.prank(holders[i]);
            vault.withdraw(shares, 0, new uint32[](0));
        }
        vm.clearMockedCalls();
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
        _call("deposit", bob, abi.encodeCall(vault.deposit, (1000e6, type(uint256).max)));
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
        _call("deposit", bob, abi.encodeCall(vault.deposit, (1000e6, type(uint256).max)));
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

    function _mockOracles() internal {
        vm.etch(HLConstants.ORACLE_PX_PRECOMPILE_ADDRESS, type(OracleStub).runtimeCode);
        for (uint256 i = 0; i < perps.length; i++) {
            OracleStub(HLConstants.ORACLE_PX_PRECOMPILE_ADDRESS).set(perps[i], HYPE_ORACLE_RAW);
        }
    }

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

    /// @dev Sends `data` from `sender` to the vault, after measuring it (see the contract notes), and asserts the
    ///      chain estimate stays within CHAIN_BUDGET. Returns what the real call returned.
    function _call(string memory what, address sender, bytes memory data) internal returns (bytes memory ret) {
        uint256 start = vm.snapshotState();

        // 1. Record every precompile read and CoreWriter action.
        vm.startStateDiffRecording();
        uint256 simGas = _send(what, sender, data);
        VmSafe.AccountAccess[] memory accesses = vm.stopAndReturnStateDiff();
        vm.revertToState(start);

        // 2. Answer each read with its own result and mock the CoreWriter out; price them at the chain's rates.
        Price memory p = _mockAndPrice(accesses);
        vm.mockCall(CORE_WRITER, abi.encodeWithSignature("sendRawAction(bytes)"), "");
        uint256 evmGas = _send(what, sender, data);
        vm.revertToState(start);
        // The oracle stub keeps its prices in storage, so no mock is left that the scenario needs.
        vm.clearMockedCalls();
        uint256 chain = 21_000 + 16 * data.length + evmGas + p.readGas + p.otherGas;

        // 3. The real call.
        vm.prank(sender);
        bool ok;
        (ok, ret) = address(vault).call(data);
        require(ok, string.concat(what, " reverted"));

        emit log_named_uint(string.concat(what, ": gas (simulator)"), simGas);
        emit log_named_uint(string.concat(what, ": EVM gas without HyperCore"), evmGas);
        emit log_named_uint(string.concat(what, ": precompile reads"), p.reads);
        emit log_named_uint(string.concat(what, ": their chain gas"), p.readGas);
        emit log_named_uint(string.concat(what, ": CoreWriter actions"), p.actions);
        emit log_named_uint(string.concat(what, ": USDC transfers"), p.transfers);
        emit log_named_uint(string.concat(what, ": chain gas (estimate)"), chain);
        if (chain > worst) worst = chain;
        assertLe(chain, CHAIN_BUDGET, string.concat(what, " fits 2.5M of a small block"));
    }

    struct Price {
        uint256 reads;
        uint256 readGas;
        uint256 actions;
        uint256 transfers;
        uint256 otherGas;
    }

    /// @dev Sends `data` from `sender` and returns the gas it used; reverts if the call does.
    function _send(string memory what, address sender, bytes memory data) internal returns (uint256 used) {
        vm.prank(sender);
        uint256 gas = gasleft();
        (bool ok,) = address(vault).call(data);
        used = gas - gasleft();
        require(ok, string.concat(what, " reverted"));
    }

    /// @dev Mocks each precompile read in `accesses` with its own result and returns the chain price of the reads,
    ///      CoreWriter actions, CoreDepositWallet credits and USDC transfers.
    function _mockAndPrice(VmSafe.AccountAccess[] memory accesses) internal returns (Price memory p) {
        for (uint256 i = 0; i < accesses.length; i++) {
            VmSafe.AccountAccess memory a = accesses[i];
            if (a.kind != VmSafe.AccountAccessKind.Call && a.kind != VmSafe.AccountAccessKind.StaticCall) continue;
            uint160 to = uint160(a.account);
            if (to >= 0x800 && to < 0x800 + 0x20) {
                (bool readOk, bytes memory out) = a.account.staticcall(a.data);
                if (readOk) {
                    vm.mockCall(a.account, a.data, out);
                    p.readGas += 2000 + 65 * (a.data.length + out.length);
                } else {
                    vm.mockCallRevert(a.account, a.data, out);
                    p.readGas += FAILED_READ_GAS;
                }
                p.reads++;
            } else if (a.account == CORE_WRITER) {
                p.actions++;
                p.otherGas += CW_GAS;
            } else if (a.account == HLConstants.CORE_DEPOSIT_WALLET && a.kind == VmSafe.AccountAccessKind.Call) {
                p.otherGas += CDW_GAS;
            } else if (a.account == address(usdc) && a.kind == VmSafe.AccountAccessKind.Call) {
                p.transfers++;
                p.otherGas += USDC_PROXY_GAS;
            }
        }
    }
}
