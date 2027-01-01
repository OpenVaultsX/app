// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../../src/OpenVault.sol";
import {IOpenVault} from "../../../src/interfaces/IOpenVault.sol";
import {PRICE_SCALE} from "../../../src/types/Constants.sol";
import {AssetState, PlatformTunables, TradingMode, VaultParams} from "../../../src/types/VaultTypes.sol";
import {HlAccountHyperCore} from "../../mocks/HlAccountSim.sol";
import {LateCoreWriter} from "../../mocks/LateCoreWriter.sol";
import {SpotHoldPrecompile} from "../../mocks/SpotHoldSim.sol";
import {VaultTestBase} from "../../utils/VaultTestBase.sol";

/// @notice Independent review of feat/no-market-caps: the strict active set is the only list the closes, the stop and
///         the worse-side pricing read. On master a strict stop closed every listed market and every listed token was
///         in the NAV, so nothing could escape. Here an asset leaves the walks through `prune`, and comes back only
///         through the leader's next opening order or `trackSpot`. If the asset then fills (an order HyperCore runs
///         later than `coreCreditBlocks`, or a resting order whose released cancel did not take effect), nothing in
///         the contract ever reads it again unless the leader chooses to.
///
///         H-1 (perps) is fixed: `prune` waits at least PRUNE_FLOOR_BLOCKS (30) whatever `coreCreditBlocks` says,
///         anyone can `reactivate` a listed perp holding a position outside the active set (during a stop and past
///         MAX_ACTIVE too), and a strict `emergencyClose` takes any listed perp the caller names. The `test_fixed_*`
///         and `test_reactivate_*` tests pin that. H-2 (a pruned spot token that fills later) is fixed by the owner's
///         choice: no token is pruned while any USDC is on hold (a resting spot buy), and a cancel
///         releases a counted order only once it is PRUNE_FLOOR_BLOCKS and 30 s old; the `test_fixed_H2_*` tests.
contract ActiveSetRegressionTest is VaultTestBase {
    uint32 internal constant OTHER_PERP = HYPE_PERP + 1;
    uint8 internal constant GTC = 2;
    uint8 internal constant IOC = 3;
    uint64 internal constant USDC_TOKEN = 0;
    address internal constant SPOT_BALANCE = 0x0000000000000000000000000000000000000801;

    function setUp() public override {
        super.setUp();
        hyperCore.registerPerpAssetInfo(
            OTHER_PERP,
            PrecompileLib.PerpAssetInfo({
                coin: "OTHER", marginTableId: 52, szDecimals: 2, maxLeverage: 10, onlyIsolated: false
            })
        );
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        _mockOraclePx(OTHER_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setMarkPx(OTHER_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setSpotPx(uint32(HYPE_SPOT), 25e6);
    }

    function _strict(uint32[] memory markets) internal returns (OpenVault vault) {
        VaultParams memory params = _params(TradingMode.Strict);
        params.markets = markets;
        vault = _createVault(params);
    }

    function _setCreditBlocks(uint16 blocks) internal {
        PlatformTunables memory t = factory.tunables();
        t.coreCreditBlocks = blocks;
        vm.prank(owner);
        factory.setTunables(t);
    }

    function _isActive(OpenVault vault, uint32 asset) internal view returns (bool) {
        (, AssetState memory state) = vault.activeMarkets(asset);
        return state.active;
    }

    /// @dev A strict vault listing HYPE and OTHER with Alice's 20,000, `coreCreditBlocks` at its minimum (5), and
    ///      HyperCore running the leader's opening IOC of 200 OTHER (5,000 USD) `delay` seconds after its block.
    function _lateOpen(uint256 delay) internal returns (OpenVault vault) {
        _setCreditBlocks(5);
        uint32[] memory markets = new uint32[](2);
        markets[0] = HYPE_PERP;
        markets[1] = OTHER_PERP;
        vault = _strict(markets);
        _deposit(vault, alice, 20_000e6);
        // HyperCore runs limit orders `delay` s after their block from here (the simulator: one block per second).
        LateCoreWriter(CORE_WRITER).setActionDelay(HLConstants.LIMIT_ORDER_ACTION, delay);
        CoreSimulatorLib.forcePerpLeverage(address(vault), OTHER_PERP, 5);
        vm.prank(leader);
        vault.placeOrder(OTHER_PERP, true, 25.25e8, 200e8, false, IOC, 0);
        assertTrue(_isActive(vault, OTHER_PERP));
    }

    /// @dev Prunes OTHER once the floor has passed and lets the late order land: 200 OTHER held outside the walks.
    function _hide(OpenVault vault) internal returns (int64 hidden) {
        _nextBlocks(31);
        assertEq(PrecompileLib.position(address(vault), OTHER_PERP).szi, 0, "not landed yet");
        vm.prank(keeper);
        vault.prune(OTHER_PERP);
        assertFalse(_isActive(vault, OTHER_PERP));
        _nextBlocks(10);
        LateCoreWriter(CORE_WRITER).setActionDelay(HLConstants.LIMIT_ORDER_ACTION, 0);
        hidden = PrecompileLib.position(address(vault), OTHER_PERP).szi;
        assertEq(hidden, 20_000, "200 OTHER held outside the active set");
    }

    /// @notice Regression for F1 (H-1), the reviewer's timing: `coreCreditBlocks` at 5 and the opening IOC run 7 s
    ///         late. Was: anyone pruned at 6 blocks, the fill landed outside the active set, and the stop never closed
    ///         it (`distribute` reverted `PositionsOpen` for good). Fixed: `prune` waits PRUNE_FLOOR_BLOCKS (30)
    ///         whatever the parameter, so it is refused before the fill and after it (a position); the market stays
    ///         in the walks, a withdrawal closes its share, the stop closes it and the holders are paid.
    function test_fixed_lateFillAfterPrune_pruneWaitsTheFloor_stopClosesIt() public {
        OpenVault vault = _lateOpen(7);
        assertEq(vault.PRUNE_FLOOR_BLOCKS(), 30);
        _nextBlocks(6);
        assertEq(PrecompileLib.position(address(vault), OTHER_PERP).szi, 0, "not landed yet");
        vm.prank(keeper);
        vm.expectRevert(IOpenVault.CannotPrune.selector);
        vault.prune(OTHER_PERP);
        _nextBlocks(1);
        LateCoreWriter(CORE_WRITER).setActionDelay(HLConstants.LIMIT_ORDER_ACTION, 0);
        int64 held = PrecompileLib.position(address(vault), OTHER_PERP).szi;
        assertEq(held, 20_000, "landed, inside the active set");
        _nextBlocks(30);
        vm.prank(keeper);
        vm.expectRevert(IOpenVault.CannotPrune.selector);
        vault.prune(OTHER_PERP);

        // The worse-side pricing reads it: its mark 5% under the oracle prices the deposit above the mark price.
        CoreSimulatorLib.setMarkPx(OTHER_PERP, HYPE_ORACLE_RAW * 95 / 100);
        _nextBlocks(1);
        (uint256 depositPrice,) = vault.quotePrices();
        assertGt(depositPrice, vault.sharePrice(), "the long is priced at the oracle for a depositor");
        CoreSimulatorLib.setMarkPx(OTHER_PERP, HYPE_ORACLE_RAW);
        _nextBlocks(1);

        // A withdrawal while the margin is in use: the closing round reads it and cuts part of it.
        _useAllMargin(vault);
        uint256 quarter = vault.balanceOf(alice) / 4;
        vm.prank(alice);
        vault.withdraw(quarter, 0, new uint32[](0));
        _nextBlocks(2);
        assertLt(PrecompileLib.position(address(vault), OTHER_PERP).szi, held, "its share closed");

        _stop(vault);
        _nextBlocks(2);
        assertEq(PrecompileLib.position(address(vault), OTHER_PERP).szi, 0, "the stop closes it");
        uint256 aliceBefore = usdc.balanceOf(alice);
        _distributeAll(vault, 10);
        assertGt(usdc.balanceOf(alice) - aliceBefore, 14_000e6, "the holders are paid");
    }

    /// @notice Regression for F1 (H-1), an order later than the floor (40 s): the prune at 31 blocks is allowed and the
    ///         fill lands outside the walks. Fixed: anyone (here a keeper, after the stop) calls `reactivate`; the
    ///         market is back in the active set, the next stop step closes it, and `distribute` pays the holders.
    function test_fixed_fillLaterThanTheFloor_anyoneReactivates_stopClosesIt() public {
        OpenVault vault = _lateOpen(40);
        _hide(vault);
        _stop(vault);
        uint256 aliceBefore = usdc.balanceOf(alice);
        vm.prank(keeper);
        vm.expectRevert(IOpenVault.PositionsOpen.selector);
        vault.distribute(10);

        vm.expectEmit(true, false, false, false, address(vault));
        emit IOpenVault.MarketActivated(OTHER_PERP);
        vm.prank(keeper);
        vault.reactivate(OTHER_PERP);
        assertTrue(_isActive(vault, OTHER_PERP));
        vm.warp(block.timestamp + vault.EMERGENCY_STEP_DELAY());
        vm.prank(keeper);
        vault.emergencyClose(new uint32[](0));
        _nextBlocks(2);
        assertEq(PrecompileLib.position(address(vault), OTHER_PERP).szi, 0, "closed");
        _distributeAll(vault, 10);
        assertGt(usdc.balanceOf(alice) - aliceBefore, 14_000e6, "the holders are paid");
    }

    /// @notice Regression for F1 (H-1): a strict `emergencyClose` takes a listed perp the caller names that holds a
    ///         position outside the active set (was: the list was ignored in strict mode), with no separate call.
    function test_fixed_hiddenPerpNamedInEmergencyClose_isClosed() public {
        OpenVault vault = _lateOpen(40);
        _hide(vault);
        _stop(vault);
        uint32[] memory named = new uint32[](1);
        named[0] = OTHER_PERP;
        vm.warp(block.timestamp + vault.EMERGENCY_STEP_DELAY());
        vm.prank(keeper);
        vault.emergencyClose(named);
        assertTrue(_isActive(vault, OTHER_PERP), "named and holding: back in the walks");
        _nextBlocks(2);
        assertEq(PrecompileLib.position(address(vault), OTHER_PERP).szi, 0, "closed in the same step");
        uint256 aliceBefore = usdc.balanceOf(alice);
        _distributeAll(vault, 10);
        assertGt(usdc.balanceOf(alice) - aliceBefore, 14_000e6);
    }

    /// @notice `reactivate` before a stop, by anyone: the hidden long is read again by the worse-side pricing (its
    ///         mark 5% under the oracle lifts the deposit price) and a withdrawal closes its share of it.
    function test_reactivate_anyoneBeforeAStop_walksReadItAgain() public {
        OpenVault vault = _lateOpen(40);
        int64 hidden = _hide(vault);
        CoreSimulatorLib.setMarkPx(OTHER_PERP, HYPE_ORACLE_RAW * 95 / 100);
        _nextBlocks(1);
        (uint256 before,) = vault.quotePrices();
        assertEq(before, vault.sharePrice(), "hidden: no worse-side adjustment");
        vm.prank(makeAddr("anyone"));
        vault.reactivate(OTHER_PERP);
        (uint256 depositPrice,) = vault.quotePrices();
        assertGt(depositPrice, vault.sharePrice(), "read again");
        CoreSimulatorLib.setMarkPx(OTHER_PERP, HYPE_ORACLE_RAW);
        _nextBlocks(1);
        _useAllMargin(vault);
        uint256 quarter = vault.balanceOf(alice) / 4;
        vm.prank(alice);
        vault.withdraw(quarter, 0, new uint32[](0));
        _nextBlocks(2);
        assertLt(PrecompileLib.position(address(vault), OTHER_PERP).szi, hidden, "its share closed");
    }

    /// @notice `reactivate` is refused for an unlisted market or a spot pair (`MarketNotAllowed`), for a listed perp
    ///         that is flat or already active (`NothingToClose`), and in Agent mode (`WrongMode`).
    function test_reactivate_refusedUnlistedSpotFlatOrActive() public {
        OpenVault vault = _lateOpen(0);
        // Review 3 (R3-2): `reactivate` waits while a deposit is in flight, and a deposit counts as landed only once
        // the account rose by all of it (the open position's fee keeps it short): past the in-flight window.
        _nextBlocks(_creditBlocks() + 1);
        vm.startPrank(keeper);
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.MarketNotAllowed.selector, HYPE_PERP + 2));
        vault.reactivate(HYPE_PERP + 2);
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.MarketNotAllowed.selector, HYPE_SPOT_ASSET));
        vault.reactivate(HYPE_SPOT_ASSET);
        vm.expectRevert(IOpenVault.NothingToClose.selector);
        vault.reactivate(HYPE_PERP); // listed, flat, never active
        vm.expectRevert(IOpenVault.NothingToClose.selector);
        vault.reactivate(OTHER_PERP); // holding, but active
        vm.stopPrank();
        OpenVault agent = _createVault(TradingMode.Agent);
        vm.expectRevert(IOpenVault.WrongMode.selector);
        agent.reactivate(HYPE_PERP);
    }

    /// @notice `reactivate` past MAX_ACTIVE: 30 markets active and a position outside them (an order the vault's
    ///         account ran without the market being active, as a late fill does). The 31st joins all the same, since
    ///         a position the walks do not read must never stay so; a new opening order is still refused.
    function test_reactivate_pastMaxActive() public {
        PrecompileLib.PerpAssetInfo memory info = PrecompileLib.PerpAssetInfo({
            coin: "TEST", marginTableId: 52, szDecimals: 2, maxLeverage: 10, onlyIsolated: false
        });
        uint32[] memory markets = new uint32[](32);
        for (uint32 i = 0; i < 32; i++) {
            markets[i] = HYPE_PERP + i;
            if (i > 1) hyperCore.registerPerpAssetInfo(HYPE_PERP + i, info);
            _mockOraclePx(HYPE_PERP + i, HYPE_ORACLE_RAW);
            CoreSimulatorLib.setMarkPx(HYPE_PERP + i, HYPE_ORACLE_RAW);
        }
        OpenVault vault = _strict(markets);
        _deposit(vault, alice, 20_000e6);
        vm.startPrank(leader);
        for (uint32 i = 0; i < 30; i++) {
            vault.placeOrder(HYPE_PERP + i, true, 24.8e8, 1e8, false, IOC, 0);
        }
        vm.stopPrank();
        // A position on the 31st market the walks do not read.
        uint32 extra = HYPE_PERP + 31;
        CoreSimulatorLib.forcePerpLeverage(address(vault), extra, 5);
        bytes memory order = abi.encode(extra, true, uint64(25.25e8), uint64(4e8), false, IOC, uint128(0));
        vm.prank(address(vault));
        (bool ok,) = CORE_WRITER.call(abi.encodeWithSignature("sendRawAction(bytes)", _action(1, order)));
        require(ok);
        _nextBlocks(2);
        assertEq(PrecompileLib.position(address(vault), extra).szi, 400);

        vm.prank(keeper);
        vault.reactivate(extra);
        (uint32[] memory active,) = vault.activeMarkets(0);
        assertEq(active.length, 31, "past MAX_ACTIVE");
        vm.prank(leader);
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.TooManyOpen.selector, 30));
        vault.placeOrder(HYPE_PERP + 30, true, 24.8e8, 1e8, false, IOC, 0);
    }

    /// @dev Spot holds as HyperCore keeps them (the owner's fact, SECURITY_REVIEW H-2): the simulator's precompile returns `hold` 0, so the
    ///      H-2 tests etch the focused mock in test/mocks/SpotHoldSim.sol (resting spot orders hold their quote or
    ///      base token; cancels still do not take effect unless `dropPending` says so).
    function _modelSpotHolds() internal {
        vm.etch(address(hyperCore), address(new HlAccountHyperCore()).code);
        vm.etch(SPOT_BALANCE, type(SpotHoldPrecompile).runtimeCode);
        vm.allowCheatcodes(SPOT_BALANCE);
    }

    /// @dev A strict vault listing HYPE and the HYPE/USDC pair with Alice's 20,000; 10,500 USDC moved to spot.
    function _spotVault(address trading) internal returns (OpenVault vault) {
        _modelSpotHolds();
        vm.prank(owner);
        factory.setSpotMarket(HYPE_SPOT, HYPE_PERP, true);
        uint32[] memory markets = new uint32[](2);
        markets[0] = HYPE_PERP;
        markets[1] = HYPE_SPOT_ASSET;
        vault = _strict(markets);
        _deposit(vault, alice, 20_000e6);
        if (trading != leader) {
            vm.prank(leader);
            vault.setTrader(trading, uint64(block.timestamp + 30 days));
        }
        vm.prank(trading);
        vault.moveUsdc(10_500e6, false);
        _nextBlocks(1);
    }

    function _usdcHold(OpenVault vault) internal view returns (uint64) {
        return PrecompileLib.spotBalance(address(vault), USDC_TOKEN).hold;
    }

    /// @notice Regression for F2 (H-2), the reviewer's attack (fixed, owner's choice): a resting buy whose cancel does
    ///         not take effect (W6, W8; the simulator ignores cancels). The cancel is sent once the order is old enough
    ///         to release it, so the count is gone; still `prune` is refused while any USDC is on hold (what
    ///         resting spot buys lock), so the token stays in the NAV. When the buy fills, the token is held and
    ///         counted, prune is refused by its balance, a later depositor buys in at the fair price and gains nothing,
    ///         and Alice keeps her money.
    function test_fixed_H2_releasedCancelLeavesRestingBuy_pruneRefusedWhileUsdcOnHold_fillCounted() public {
        OpenVault vault = _spotVault(leader);
        uint256 aliceStart = vault.balanceOf(alice) * vault.sharePrice() / PRICE_SCALE;

        // The leader rests a buy of 400 HYPE at 24.8 (0.8% under the oracle, in band): 9,920 USDC on hold.
        vm.prank(leader);
        vault.placeOrder(HYPE_SPOT_ASSET, true, 24.8e8, 400e8, false, GTC, 7);
        _nextBlocks(1);
        assertEq(_usdcHold(vault), 9920e8, "the resting buy holds 9,920 USDC");
        // Old enough: the cancel releases the count, but does not take effect.
        _nextBlocks(_pruneBlocks() + 1);
        vm.prank(leader);
        vault.cancelOrder(HYPE_SPOT_ASSET, 7);
        (, AssetState memory st) = vault.activeMarkets(HYPE_SPOT_ASSET);
        assertEq(st.resting, 0, "released");
        _nextBlocks(_pruneBlocks() + 1);
        assertEq(_usdcHold(vault), 9920e8, "still resting");

        // Was: pruned here and the fill went uncounted. Now refused while USDC is on hold.
        vm.prank(keeper);
        vm.expectRevert(IOpenVault.CannotPrune.selector);
        vault.prune(HYPE_SPOT_ASSET);
        assertEq(_trackedSpots(vault).length, 1, "token still in the NAV");

        // The price comes to the resting buy: the NAV counts the 400 HYPE it bought.
        int256 navBefore = vault.netAssets();
        CoreSimulatorLib.setSpotPx(uint32(HYPE_SPOT), 24.8e6);
        _nextBlocks(1);
        assertEq(PrecompileLib.spotBalance(address(vault), HYPE_TOKEN).total, 400e8, "filled");
        assertEq(_usdcHold(vault), 0, "nothing on hold");
        assertTrue(_isActive(vault, HYPE_SPOT_ASSET), "still active");
        int256 navAfter = vault.netAssets();
        assertApproxEqAbs(navAfter, navBefore, 100e6, "NAV counts the token (bought 0.8% under its oracle)");
        vm.prank(keeper);
        vm.expectRevert(IOpenVault.CannotPrune.selector);
        vault.prune(HYPE_SPOT_ASSET);

        // Bob deposits at the fair price; `trackSpot` changes nothing (already counted).
        uint256 shares = _deposit(vault, bob, 11_000e6);
        uint256 bobBefore = shares * vault.sharePrice() / PRICE_SCALE;
        vm.prank(leader);
        vault.trackSpot(HYPE_TOKEN, HYPE_SPOT);
        uint256 bobWorth = shares * vault.sharePrice() / PRICE_SCALE;
        assertEq(bobWorth, bobBefore, "trackSpot moves nothing");
        assertLe(bobWorth, 11_000e6, "no gain on 11k");
        assertGt(vault.balanceOf(alice) * vault.sharePrice() / PRICE_SCALE + 150e6, aliceStart, "alice keeps her money");
    }

    /// @notice Regression for F2 (H-2), the trading key alone: a cancel sent in the order's own block keeps it counted
    ///         (the exposure-release rule), a later one releases it, and `prune` is refused all along while the buy
    ///         rests (USDC on hold); after the fill the token is counted, so the one-unit buy moves nothing.
    function test_fixed_H2_tradingKeyAlone_pruneRefused_oneUnitBuyMovesNothing() public {
        address key = makeAddr("tradingKey");
        OpenVault vault = _spotVault(key);
        vm.startPrank(key);
        vault.placeOrder(HYPE_SPOT_ASSET, true, 24.8e8, 400e8, false, GTC, 7);
        vault.cancelOrder(HYPE_SPOT_ASSET, 7);
        vm.stopPrank();
        (, AssetState memory st) = vault.activeMarkets(HYPE_SPOT_ASSET);
        assertEq(st.resting, 1, "an early cancel releases nothing");
        _nextBlocks(_pruneBlocks() + 1);
        vm.prank(keeper);
        vm.expectRevert(IOpenVault.CannotPrune.selector);
        vault.prune(HYPE_SPOT_ASSET);

        vm.prank(key);
        vault.cancelOrder(HYPE_SPOT_ASSET, 7);
        _nextBlocks(_pruneBlocks() + 1);
        vm.prank(keeper);
        vm.expectRevert(IOpenVault.CannotPrune.selector);
        vault.prune(HYPE_SPOT_ASSET);

        CoreSimulatorLib.setSpotPx(uint32(HYPE_SPOT), 24.8e6);
        _nextBlocks(1);
        assertEq(_trackedSpots(vault).length, 1, "token counted at the fill");
        uint256 shares = _deposit(vault, bob, 11_000e6);
        uint256 before = shares * vault.sharePrice() / PRICE_SCALE;
        vm.prank(key);
        vault.placeOrder(HYPE_SPOT_ASSET, true, 24.8e8, 1, false, IOC, 0);
        assertEq(shares * vault.sharePrice() / PRICE_SCALE, before, "the key's one-unit order moves nothing");
    }

    /// @notice H-2 fix, the other way: once the resting buy is really cancelled (no USDC on hold) and the count
    ///         released, an empty token is pruned as before.
    function test_fixed_H2_cancelTookEffect_pruneAllowed() public {
        OpenVault vault = _spotVault(leader);
        vm.prank(leader);
        vault.placeOrder(HYPE_SPOT_ASSET, true, 24.8e8, 400e8, false, GTC, 7);
        _nextBlocks(_pruneBlocks() + 1);
        vm.prank(leader);
        vault.cancelOrder(HYPE_SPOT_ASSET, 7);
        HlAccountHyperCore(payable(address(hyperCore))).dropPending(address(vault), 7);
        _nextBlocks(_pruneBlocks() + 1);
        assertEq(_usdcHold(vault), 0);
        vm.prank(keeper);
        vault.prune(HYPE_SPOT_ASSET);
        assertEq(_trackedSpots(vault).length, 0, "pruned");
    }

    /// @notice H-2 fix, any token: a resting buy of one listed token keeps every token from being pruned (USDC on
    ///         hold is not per token).
    function test_fixed_H2_buyRestingOnAnotherToken_noTokenPruned() public {
        OpenVault vault = _spotVault(leader);
        // A dust balance of HYPE (bought with an IOC) on a token with no resting order of its own.
        vm.prank(leader);
        vault.placeOrder(HYPE_SPOT_ASSET, true, 25.2e8, 0.3e8, false, IOC, 0);
        _nextBlocks(1);
        assertEq(PrecompileLib.spotBalance(address(vault), HYPE_TOKEN).total, 0.3e8);
        // Any USDC on hold (here put there directly: a second listed pair is not needed to show it) blocks the prune.
        _nextBlocks(_pruneBlocks() + 1);
        PrecompileLib.SpotBalance memory real = PrecompileLib.spotBalance(address(vault), USDC_TOKEN);
        real.hold = 1e8;
        vm.mockCall(SPOT_BALANCE, abi.encode(address(vault), USDC_TOKEN), abi.encode(real));
        vm.prank(keeper);
        vm.expectRevert(IOpenVault.CannotPrune.selector);
        vault.prune(HYPE_SPOT_ASSET);
        real.hold = 0;
        vm.mockCall(SPOT_BALANCE, abi.encode(address(vault), USDC_TOKEN), abi.encode(real));
        vm.prank(keeper);
        vault.prune(HYPE_SPOT_ASSET);
    }

    /// @notice The reverse path: a resting sell holds the token itself. A token worth less than 10 USD is not pruned
    ///         while a sell of it rests (its fill brings USDC, which the NAV counts, so this only keeps the rule
    ///         "nothing rests on a pruned token"); once the sell is gone it is.
    function test_fixed_H2_restingSellOfDust_pruneRefusedUntilGone() public {
        OpenVault vault = _spotVault(leader);
        vm.startPrank(leader);
        vault.placeOrder(HYPE_SPOT_ASSET, true, 25.2e8, 0.3e8, false, IOC, 0);
        _nextBlocks(1);
        vault.placeOrder(HYPE_SPOT_ASSET, false, 25.2e8, 0.3e8, false, GTC, 9);
        vm.stopPrank();
        _nextBlocks(_pruneBlocks() + 1);
        assertEq(PrecompileLib.spotBalance(address(vault), HYPE_TOKEN).hold, 0.3e8, "the sell holds the token");
        assertEq(_usdcHold(vault), 0, "a sell holds no USDC");
        vm.prank(keeper);
        vm.expectRevert(IOpenVault.CannotPrune.selector);
        vault.prune(HYPE_SPOT_ASSET);
        HlAccountHyperCore(payable(address(hyperCore))).dropPending(address(vault), 9);
        vm.prank(keeper);
        vault.prune(HYPE_SPOT_ASSET);
    }
}
