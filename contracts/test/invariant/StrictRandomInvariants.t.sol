// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {PlatformTunables, TradingMode, VaultParams, Withdrawal} from "../../src/types/VaultTypes.sol";
import {SpotHoldPrecompile} from "../mocks/SpotHoldSim.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";
import {StrictRandomActions} from "./StrictRandomActions.sol";
import {StrictRandomHandler} from "./StrictRandomHandler.sol";
import {
    ChaosCoreWriter,
    HlSummaryPrecompile,
    HlWithdrawablePrecompile,
    NoLendingPrecompile,
    PxStub,
    SimHyperCore
} from "./StrictRandomSim.sol";

/// @notice Shared setup of the random strict-vault campaign: 32 listed perps and 4 listed spot pairs (so the active
///         set can reach MAX_ACTIVE and rounds need several calls), four depositors, the leader, a trading key and two
///         outsiders, on the simulator with HyperCore's account value, reduce-only, IOC expiry, cancels, spot holds and
///         switchable faults (StrictRandomSim.sol).
abstract contract StrictRandomBase is VaultTestBase {
    uint32 internal constant NPERPS = 32;
    uint64 internal constant FIRST_SPOT = 300;
    uint32 internal constant NSPOTS = 4;
    uint64 internal constant BASE_PX = 250_000;
    uint32 internal constant LEVERAGE = 4;

    OpenVault internal vault;
    StrictRandomHandler internal handler;
    address internal trader = makeAddr("trader");
    address internal carol = makeAddr("carol");
    address internal dave = makeAddr("dave");
    address internal stranger = makeAddr("stranger");
    address internal mallory = makeAddr("mallory");
    uint32[] internal perpList;
    uint32[] internal spotList;
    uint32[] internal spotOracles;

    function setUp() public virtual override {
        super.setUp();
        _installSimulator();
        _listMarkets();
        vm.prank(owner);
        factory.setPlatformEntryFee(1000);
        // The platform's trading fee on market orders (the `setTunables` action moves it).
        PlatformTunables memory t = factory.tunables();
        t.platformTradeFeeBps = 5;
        vm.prank(owner);
        factory.setTunables(t);
        // The platform's HyperCore accounts exist (an EOA with perp value, docs/DEPLOY.md), the builder action's
        // candidates too: no activation fee on a vault's first send to them.
        CoreSimulatorLib.forceAccountActivation(builder);
        for (uint256 i = 0; i < 3; i++) {
            CoreSimulatorLib.forceAccountActivation(address(uint160(0xB0B0 + i)));
        }

        VaultParams memory params = _params(TradingMode.Strict);
        params.entryFeeBps = 10;
        params.maxOrderNotionalBps = 2000;
        params.liquidityBufferBps = 500;
        params.maxExposureBps = 20_000;
        uint32[] memory markets = new uint32[](NPERPS + NSPOTS);
        for (uint256 i = 0; i < NPERPS; i++) {
            markets[i] = perpList[i];
        }
        for (uint256 i = 0; i < NSPOTS; i++) {
            markets[NPERPS + i] = spotList[i];
        }
        params.markets = markets;
        // Two depositors own referral codes; the vault is created with alice's, so alice is its leader referrer.
        vm.prank(alice);
        referralRouter.register("ref-alice");
        vm.prank(bob);
        referralRouter.register("ref-bob");
        // Short terms, so the campaign's warps run bindings and discount windows out (alice, the leader referrer, gets
        // her part of the trading fee as shares meanwhile).
        vm.prank(owner);
        referralRouter.setReferralTerms(2 days, 12 hours);
        vault = _createVault(params, bytes32("ref-alice"));
        for (uint256 i = 0; i < NPERPS; i++) {
            CoreSimulatorLib.forcePerpLeverage(address(vault), perpList[i], LEVERAGE);
        }

        address[] memory depositors = new address[](4);
        (depositors[0], depositors[1], depositors[2], depositors[3]) = (alice, bob, carol, dave);
        for (uint256 i = 0; i < depositors.length; i++) {
            _fund(depositors[i], 100_000e6);
            _approveVault(vault, depositors[i]);
            vm.prank(depositors[i]);
            vault.deposit(10_000e6, type(uint256).max);
        }
        vm.prank(leader);
        vault.deposit(5000e6, type(uint256).max);
        vm.prank(leader);
        vault.setTrader(trader, uint64(block.timestamp + 7 days));
        _nextBlocks(_creditBlocks() + 2);

        address[] memory outsiders = new address[](2);
        (outsiders[0], outsiders[1]) = (stranger, mallory);
        handler = new StrictRandomHandler(
            vault, factory, owner, trader, depositors, outsiders, perpList, spotList, spotOracles
        );
        bytes32[] memory codes = new bytes32[](2);
        (codes[0], codes[1]) = (bytes32("ref-alice"), bytes32("ref-bob"));
        handler.setReferralCodes(codes);
    }

    function _installSimulator() internal {
        vm.etch(address(hyperCore), address(new SimHyperCore()).code);
        vm.etch(CORE_WRITER, type(ChaosCoreWriter).runtimeCode);
        vm.etch(HLConstants.SPOT_BALANCE_PRECOMPILE_ADDRESS, type(SpotHoldPrecompile).runtimeCode);
        vm.etch(HLConstants.WITHDRAWABLE_PRECOMPILE_ADDRESS, type(HlWithdrawablePrecompile).runtimeCode);
        vm.etch(HLConstants.ACCOUNT_MARGIN_SUMMARY_PRECOMPILE_ADDRESS, type(HlSummaryPrecompile).runtimeCode);
        vm.etch(HLConstants.ORACLE_PX_PRECOMPILE_ADDRESS, type(PxStub).runtimeCode);
        vm.etch(HLConstants.BORROW_LEND_USER_STATE_PRECOMPILE_ADDRESS, type(NoLendingPrecompile).runtimeCode);
    }

    function _listMarkets() internal {
        PrecompileLib.PerpAssetInfo memory info = PrecompileLib.PerpAssetInfo({
            coin: "TEST", marginTableId: 52, szDecimals: 2, maxLeverage: 10, onlyIsolated: false
        });
        for (uint32 i = 0; i < NPERPS; i++) {
            uint32 perp = HYPE_PERP + i;
            if (i > 0) hyperCore.registerPerpAssetInfo(perp, info);
            perpList.push(perp);
            PxStub(HLConstants.ORACLE_PX_PRECOMPILE_ADDRESS).set(perp, BASE_PX);
            CoreSimulatorLib.setMarkPx(perp, BASE_PX);
        }
        for (uint32 i = 0; i < NSPOTS; i++) {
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
            // Spot raw price has 8 - szDecimals = 6 decimals: 25e6 = 25 USD, as the oracle perp.
            CoreSimulatorLib.setSpotPx(uint32(index), uint64(BASE_PX) * 100);
            uint32 oraclePerp = HYPE_PERP + i;
            vm.prank(owner);
            factory.setSpotMarket(index, oraclePerp, true);
            ChaosCoreWriter(CORE_WRITER).setSpotOracle(uint32(10_000 + index), oraclePerp);
            spotList.push(uint32(10_000 + index));
            spotOracles.push(oraclePerp);
        }
    }

    function _logStats() internal {
        emit log_named_uint("steps", handler.step());
        string[13] memory names = [
            "",
            "deposit",
            "withdraw",
            "processWithdrawal",
            "(unused)",
            "placeOrder",
            "cancelOrder",
            "prune",
            "reactivate",
            "triggerEmergency",
            "emergencyClose",
            "distribute",
            "other"
        ];
        for (uint8 k = 1; k < 13; k++) {
            emit log_named_string(
                names[k],
                string.concat(
                    vm.toString(handler.callsOk(k)),
                    " ok / ",
                    vm.toString(handler.calls(k)),
                    " calls, max chain gas ",
                    vm.toString(handler.maxChainGas(k))
                )
            );
        }
        emit log_named_uint("gas estimates", handler.gasEstimates());
        emit log_named_uint("calls over the 2.5M budget", handler.overBudget());
        emit log_named_uint("most active assets", handler.maxActiveSeen());
        emit log_named_uint("most open perps", handler.maxOpenPerpsSeen());
        emit log_named_uint("closing rounds sent", handler.rounds());
        emit log_named_uint("closing rounds of more than one call", handler.chunkedRounds());
        emit log_named_uint("closing charges collected (USDC, 6 dp)", handler.chargesCollected());
        (int256 cost, uint256 filled) = handler.closingCost();
        emit log_named_int("closing rounds' realised cost vs their reference, incl. fees (USDC, 6 dp)", cost);
        emit log_named_uint("closing rounds' filled notional (USDC, 6 dp)", filled);
        emit log_named_uint("hidden positions/tokens seen", handler.hiddenSeen());
        emit log_named_uint("prunes", handler.prunes());
        emit log_named_uint("reactivations", handler.reactivations());
        emit log_named_uint("stops", handler.stops());
        emit log_named_uint("liquidations (simulator)", handler.liquidations());
        emit log_named_uint("cancels that released", handler.cancelsReleased());
        emit log_named_uint("USDC gifts sent to the HyperCore account", handler.usdcGiftCount());
        emit log_named_uint("calls in which an unseen deposit read landed (R3-R5)", handler.inFlightReadLandedInCall());
        emit log_named_uint("platform trading fees charged (USDC, 6 dp)", handler.tradeFeesCharged());
        emit log_named_uint("fee drain attempts (oversized reduce-only orders, churn)", handler.feeDrainAttempts());
        emit log_named_uint("largest trading fee one call charged (USDC, 6 dp)", handler.maxFeeSeen());
        emit log_named_uint("leader shares paid for trading fees", handler.leaderSharesPaid());
        emit log_named_uint("opening orders refused for the leader's stake", handler.openingRefusedForStake());
        emit log_named_uint("closing market orders that paid no fee", handler.closingFreeForStake());
        emit log_named_uint(
            "distribution checks with a token worth 10 USD but under one sellable minimum", handler.subLotDustSeen()
        );
        emit log_named_uint(
            "distribute calls with nothing to share but the queue or cancellations still pending",
            handler.pendingLeftAfterDistribution()
        );
        emit log_named_uint("opening orders past the cap counting what is really in flight", handler.trueExposureOver());
        emit log_named_uint("  most over, bps of the cap", handler.trueExposureOverMaxBps());
    }
}

/// @notice Random-action campaign against a strict (Public) vault: depositors, the leader, its trading key and
///         outsiders act in any order (deposits, withdrawals, processWithdrawal / closeFor on any id, orders of every
///         kind on 32 perps and 4 spot pairs, early and late cancels, prune / reactivate, spot trades, donations to
///         the HyperCore account, price and mark moves, block and time jumps, platform tunables and builder changes,
///         stops of every kind, emergencyClose, distribute) while HyperCore runs orders late, refuses actions and
///         ignores cancels. After every call the handler checks (StrictRandomHandler):
///         - I1, conservation: within a call the NAV moves only by deposits, what withdrawals are owed, cancelled
///           amounts and distribution set-asides; across blocks only by price moves on what the vault holds, donations
///           and its fills; the queue's books (totalOwed, cumOwed, cumPaid, pendingWithdrawals, the fee shares the
///           vault holds) agree with the records; every share of every holder moves by one of the call's events;
///         - I2, the leaver's bound: a withdrawal is priced at its quote (the exit side), charged exactly its band +
///           the taker fee + the close fee on its share of the positions, and gets no more than its shares at the mark;
///           its resolution keeps exactly the filled part (the simulator's fills confirm the fraction where no other
///           order touched the market);
///         - I3, the stayers' bound: a deposit gets shares at no less than the mark price, the price for those who stay
///           never falls in a call (a resolution may give back what the request had added, no more);
///         - I7, a cancelled withdrawal leaves its owner's claim unchanged: the unfilled part's shares (burned and fee)
///           come back, uncharged, exactly once; I8, no withdrawal stays pending past one processing once its closes
///           landed (the head of the queue is resolved or gets its next chunk);
///         - after a stop `distribute` never waits on a balance no order can sell (a token whose whole lots are under
///           the 10 USD minimum), and `emergencyClose` + `distribute` alone cancel every pending withdrawal and pay
///           everyone (I5);
///         - payment strictly in request order (I4 with the liveness drive);
///         - every perp position and listed token at or above dust is active or reactivatable by anyone; at most
///           MAX_ACTIVE active (unless a reactivation took it past); resting counts match the client ids;
///         - every accepted opening perp order fits the exposure cap as the contract counts it;
///         - outsiders' calls never move anyone's shares; outsiders never trade; client ids are never reused;
///         - chain-gas estimate (M9 method) of every deposit, withdrawal, processWithdrawal, stop, emergencyClose and
///           distribute under 3M.
///         `afterInvariant` heals HyperCore, pays every withdrawal, stops the vault and distributes to every holder.
contract StrictRandomInvariantTest is StrictRandomBase {
    function setUp() public override {
        super.setUp();
        bytes4[] memory selectors = new bytes4[](32);
        uint256 n;
        selectors[n++] = StrictRandomActions.referral.selector;
        selectors[n++] = StrictRandomActions.deposit.selector;
        selectors[n++] = StrictRandomActions.deposit.selector;
        selectors[n++] = StrictRandomActions.withdraw.selector;
        selectors[n++] = StrictRandomActions.withdraw.selector;
        selectors[n++] = StrictRandomActions.process.selector;
        selectors[n++] = StrictRandomActions.process.selector;
        selectors[n++] = StrictRandomActions.process.selector;
        selectors[n++] = StrictRandomActions.withdraw.selector;
        selectors[n++] = StrictRandomActions.placeOrder.selector;
        selectors[n++] = StrictRandomActions.placeOrder.selector;
        selectors[n++] = StrictRandomActions.placeOrder.selector;
        selectors[n++] = StrictRandomActions.feeDrainAttempt.selector;
        selectors[n++] = StrictRandomActions.openMany.selector;
        selectors[n++] = StrictRandomActions.cancelOrder.selector;
        selectors[n++] = StrictRandomActions.spotTrade.selector;
        selectors[n++] = StrictRandomActions.pruneOrReactivate.selector;
        selectors[n++] = StrictRandomActions.pruneOrReactivate.selector;
        selectors[n++] = StrictRandomActions.moveOracle.selector;
        selectors[n++] = StrictRandomActions.moveOracle.selector;
        selectors[n++] = StrictRandomActions.advance.selector;
        selectors[n++] = StrictRandomActions.warp.selector;
        selectors[n++] = StrictRandomActions.donate.selector;
        selectors[n++] = StrictRandomActions.setTunables.selector;
        selectors[n++] = StrictRandomActions.builder.selector;
        selectors[n++] = StrictRandomActions.stopAttempt.selector;
        selectors[n++] = StrictRandomActions.emergencyClose.selector;
        selectors[n++] = StrictRandomActions.distribute.selector;
        selectors[n++] = StrictRandomActions.chaos.selector;
        selectors[n++] = StrictRandomActions.chaos.selector;
        selectors[n++] = StrictRandomActions.withdraw.selector;
        selectors[n++] = StrictRandomActions.process.selector;
        targetSelector(FuzzSelector({addr: address(handler), selectors: selectors}));
        targetContract(address(handler));
    }

    /// @notice Every rule listed above held after every call so far.
    function invariant_strictRandom() public view {
        assertEq(handler.violations(), 0, handler.firstViolation());
    }

    /// @notice Liveness: with HyperCore healed and markets calm, anyone gets every withdrawal paid, and after the stop
    ///         every holder is paid, every call still within the rules and the gas limit.
    function afterInvariant() public virtual {
        handler.settleAll();
        _logStats();
        assertEq(handler.violations(), 0, handler.firstViolation());
        assertTrue(handler.distributionDone(), "distribution done");
        // After a stop the records stay: the distribution paid the locked shares as their holders'.
        if (!vault.emergency()) assertEq(vault.lockedShares(), 0, "nothing owed");
    }

    /// @notice A seeded walk of 150 random actions through the same handler (all of them, in random order), then the
    ///         liveness drive; prints what the campaign reaches (forge prints no logs for a passing campaign).
    function test_coverage_seededRandomWalk() public {
        for (uint256 i = 0; i < 150; i++) {
            uint256 s = uint256(keccak256(abi.encode("walk", i)));
            uint256 a = s % 24;
            uint256 x = uint256(keccak256(abi.encode(s, 1)));
            uint256 y = uint256(keccak256(abi.encode(s, 2)));
            uint256 g = gasleft();
            if (g < 650_000_000) break;
            _walkStep(a, s, x, y);
            if (g - gasleft() > 30_000_000) {
                emit log_named_uint(
                    string.concat("heavy step ", vm.toString(i), " action ", vm.toString(a)), g - gasleft()
                );
            }
        }
        uint256 before = gasleft();
        handler.settleAll();
        emit log_named_uint("liveness drive gas (simulator)", before - gasleft());
        _logStats();
        assertEq(handler.violations(), 0, handler.firstViolation());
        assertTrue(handler.distributionDone(), "distribution done");
    }

    function _walkStep(uint256 a, uint256 s, uint256 x, uint256 y) internal {
        {
            if (a == 0 || a == 1) handler.deposit(x, y, s >> 8);
            else if (a == 2 || a == 3) handler.withdraw(x, y, s >> 8);
            else if (a == 4 || a == 5 || a == 6) handler.process(x, y);
            else if (a == 7 || a == 8) handler.placeOrder(x, y, s >> 8);
            else if (a == 9) handler.openMany(x, y);
            else if (a == 10) handler.cancelOrder(x, y);
            else if (a == 11) handler.spotTrade(x, y);
            else if (a == 12) handler.pruneOrReactivate(x, y);
            else if (a == 13 || a == 14) handler.moveOracle(x, y);
            else if (a == 15) handler.advance(x);
            else if (a == 16) handler.warp(x);
            else if (a == 17) handler.donate(x, y);
            else if (a == 18) handler.setTunables(x);
            else if (a == 19) handler.builder(x);
            else if (a == 20) handler.stopAttempt(x, y);
            else if (a == 21) handler.emergencyClose(x);
            else if (a == 22) handler.feeDrainAttempt(x, y);
            else handler.chaos(x);
        }
    }

    /// @notice The handler reaches the paths the invariants are about: more than CLOSES_PER_CALL markets open, a
    ///         withdrawal whose round takes several calls and resolves, a stop and the distribution.
    function test_sanity_manyMarketsChunkedRoundStopAndDistribution() public {
        for (uint256 i = 0; i < 4; i++) {
            handler.openMany(i, 9);
        }
        assertGt(handler.maxOpenPerpsSeen(), 8, "more than 8 perps open");
        handler.advance(40);
        // Three depositors leave with 90% of their shares: the queue is short and a round over 32 perps goes out.
        handler.withdraw(0, 9000, 0x21);
        handler.withdraw(1, 9000, 0x21);
        handler.withdraw(2, 9000, 0x21);
        for (uint256 i = 0; i < 12; i++) {
            handler.process(1, 0);
        }
        handler.advance(40);
        handler.process(1, 0);
        assertTrue(
            handler.chunkedRounds() + handler.rounds() > 0 || vault.lockedShares() == 0, "a round went out or all paid"
        );
        handler.settleAll();
        _logStats();
        assertEq(handler.violations(), 0, handler.firstViolation());
        assertTrue(handler.distributionDone(), "distribution done");
        assertTrue(_paid(vault, 0), "the withdrawal was paid");
    }

    /// @notice A withdrawal while the marks sit 3% off their oracles: the round's closes (a 2% band) cannot fill, the
    ///         claim stays what it was fixed at and no shares come back (I7); with the marks back the next round
    ///         fills and the withdrawal is paid. Both checked by the handler.
    function test_sanity_unfilledRoundKeepsTheClaim_nextRoundPays() public {
        handler.openMany(1, 3);
        handler.advance(40);
        // Marks 3% above their oracles: a short's close (a buy) at 2% over min(mark, oracle) sits under the mark.
        handler.moveOracle(0, 300);
        handler.advance(2);
        handler.withdraw(0, 5000, 0x01);
        uint256 id = vault.nextWithdrawalId() - 1;
        Withdrawal memory w = vault.withdrawal(id);
        uint256 left = vault.balanceOf(alice);
        handler.advance(_creditBlocks() + 2);
        handler.process(1, 0);
        assertEq(vault.withdrawal(id).paidAssets, w.paidAssets, "the claim is unchanged");
        assertEq(vault.balanceOf(alice), left, "no shares back");
        handler.settleHeal();
        for (uint256 i = 0; i < 8 && !_paid(vault, id); i++) {
            handler.settlePayRound(i);
        }
        _logStats();
        assertEq(handler.violations(), 0, handler.firstViolation());
        assertTrue(_paid(vault, id), "paid once the marks were back");
    }
}
