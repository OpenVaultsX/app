// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../src/OpenVault.sol";
import {VaultFactory} from "../src/VaultFactory.sol";
import {IOpenVault} from "../src/interfaces/IOpenVault.sol";
import {TrackedSpot, TradingMode, VaultParams} from "../src/types/VaultTypes.sol";
import {VaultTestBase} from "./utils/VaultTestBase.sol";

/// @notice Spot in strict vaults: only pairs the factory allows, each banded and valued by its coin's perp oracle;
///         and the leader cannot price a tracked token by another pair.
contract SpotMarketsTest is VaultTestBase {
    /// @dev HYPE/USDC in the simulator: spot index 107, token 150 (8 wei decimals, szDecimals 2).
    uint64 internal constant HYPE_SPOT = 107;
    uint64 internal constant HYPE_TOKEN = 150;
    uint32 internal constant HYPE_SPOT_ASSET = 10_107;
    /// @dev spotPx has 8 - szDecimals = 6 decimals: 25 USD.
    uint64 internal constant HYPE_SPOT_RAW = 25e6;

    function setUp() public override {
        super.setUp();
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setSpotPx(uint32(HYPE_SPOT), HYPE_SPOT_RAW);
    }

    function _allowHypeSpot() internal {
        vm.prank(owner);
        factory.setSpotMarket(HYPE_SPOT, HYPE_PERP, true);
        // Vaults created from the next block on may track it (Agent mode).
        _nextBlocks(1);
    }

    function _strictWithHypeSpot() internal returns (OpenVault) {
        VaultParams memory params = _params(TradingMode.Strict);
        params.markets = new uint32[](2);
        params.markets[0] = HYPE_PERP;
        params.markets[1] = HYPE_SPOT_ASSET;
        return _createVault(params);
    }

    function test_trackSpot_refusesAnotherPairsPrice() public {
        _allowHypeSpot();
        OpenVault vault = _createVault(TradingMode.Agent);
        // A worthless token 999 priced by the HYPE pair would count as HYPE.
        vm.prank(leader);
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.SpotMismatch.selector, uint64(999), HYPE_SPOT));
        vault.trackSpot(999, HYPE_SPOT);

        vm.prank(leader);
        vault.trackSpot(HYPE_TOKEN, HYPE_SPOT);
        assertEq(_trackedSpots(vault)[0].oracle, HYPE_PERP + 1, "priced by the perp oracle the factory set");
    }

    function test_trackSpot_onlyPairsThePlatformAllows() public {
        // A token whose only market is a thin book the leader controls could be priced at will: refused.
        OpenVault vault = _createVault(TradingMode.Strict);
        vm.prank(leader);
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.MarketNotAllowed.selector, HYPE_SPOT_ASSET));
        vault.trackSpot(HYPE_TOKEN, HYPE_SPOT);
    }

    function test_strictSpot_onlyWhenTheFactoryAllowsIt() public {
        VaultParams memory params = _params(TradingMode.Strict);
        params.markets = new uint32[](1);
        params.markets[0] = HYPE_SPOT_ASSET;
        vm.prank(leader);
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.MarketNotAllowed.selector, HYPE_SPOT_ASSET));
        factory.createVault{value: CREATION_FEE}(params, SEED);

        _allowHypeSpot();
        OpenVault vault = _strictWithHypeSpot();
        assertTrue(vault.isMarket(HYPE_SPOT_ASSET));
        TrackedSpot[] memory spots = _trackedSpots(vault);
        assertEq(spots.length, 1);
        assertEq(spots[0].token, HYPE_TOKEN);
        assertEq(spots[0].oracle, HYPE_PERP + 1);

        // Taking the pair off the list stops new vaults only.
        vm.prank(owner);
        factory.setSpotMarket(HYPE_SPOT, 0, false);
        assertTrue(vault.isMarket(HYPE_SPOT_ASSET));
        vm.prank(leader);
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.MarketNotAllowed.selector, HYPE_SPOT_ASSET));
        factory.createVault{value: CREATION_FEE}(params, SEED);
    }

    function test_setSpotMarket_onlyOwnerAndUsdcQuotedPairs() public {
        vm.prank(leader);
        vm.expectRevert();
        factory.setSpotMarket(HYPE_SPOT, HYPE_PERP, true);

        vm.startPrank(owner);
        vm.expectRevert(abi.encodeWithSelector(VaultFactory.InvalidParams.selector, "oraclePerp"));
        factory.setSpotMarket(HYPE_SPOT, 10_000, true);
        factory.setSpotMarket(HYPE_SPOT, HYPE_PERP, true);
        factory.setSpotMarket(HYPE_SPOT, HYPE_PERP, true); // listed once
        vm.stopPrank();
        assertEq(factory.spotMarkets().length, 1);
        assertEq(factory.spotOracle(HYPE_SPOT), HYPE_PERP + 1);
    }

    function test_spotOrders_areBandedByThePerpOracle() public {
        _allowHypeSpot();
        OpenVault vault = _strictWithHypeSpot();
        vm.startPrank(leader);
        vault.placeOrder(HYPE_SPOT_ASSET, true, 25e8, 1e8, false, 3, 0);
        // The leader's own ask at 2× would be bought if only the spot book counted.
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.PriceOutOfBand.selector, uint64(50e8), uint256(25e8)));
        vault.placeOrder(HYPE_SPOT_ASSET, true, 50e8, 1e8, false, 3, 0);
        vm.stopPrank();
    }

    /// @dev The platform trade fee is taken on spot orders too: size × limit price, as shares worth the fee.
    function test_tradeFee_onSpotOrder() public {
        vm.prank(owner);
        factory.setPlatformTradeFee(10);
        _allowHypeSpot();
        OpenVault vault = _strictWithHypeSpot();
        _deposit(vault, alice, 1000e6);
        vm.prank(leader);
        vault.placeOrder(HYPE_SPOT_ASSET, true, 25e8, 2e8, false, 3, 0);
        // 2 HYPE at 25 USD = 50 USDC of notional, 0.1% of it.
        uint256 worth = vault.balanceOf(address(feeRouter)) * vault.sharePrice() / vault.PRICE_SCALE();
        assertApproxEqAbs(worth, 0.05e6, 1);
    }

    /// @dev A tracked token is valued at its perp oracle only: pushing its spot book up or down moves nothing, so a
    ///      push for the moment of a deposit or withdrawal gains nothing (knowledge R16).
    function test_spotBookPushes_doNotMoveTheNav() public {
        _allowHypeSpot();
        OpenVault vault = _strictWithHypeSpot();
        int256 before = vault.netAssets();
        CoreSimulatorLib.forceSpotBalance(address(vault), HYPE_TOKEN, 10e8); // 10 HYPE
        assertEq(vault.netAssets() - before, 250e6, "valued at the 25 USD oracle, no haircut");

        CoreSimulatorLib.setSpotPx(uint32(HYPE_SPOT), HYPE_SPOT_RAW * 2);
        assertEq(vault.netAssets() - before, 250e6, "a pumped spot book is capped by the oracle");

        CoreSimulatorLib.setSpotPx(uint32(HYPE_SPOT), HYPE_SPOT_RAW / 2);
        assertEq(vault.netAssets() - before, 250e6, "a dumped spot book does not lower it either");
    }

    function test_moveUsdc_onlyLeader() public {
        OpenVault vault = _createVault(TradingMode.Strict);
        vm.prank(alice);
        vm.expectRevert(IOpenVault.NotLeader.selector);
        vault.moveUsdc(100e6, false);
        vm.prank(leader);
        vault.moveUsdc(100e6, false);
    }

    /// @dev After a stop, an untracked token (valued at zero) is sold on its book a quarter at a time, at most once a
    ///      minute; before a stop nobody can sell it for the leader, and a tracked token goes through emergencyClose.
    function test_untrackedSpotSoldAfterAStop() public {
        OpenVault vault = _createVault(TradingMode.Agent);
        CoreSimulatorLib.forceSpotBalance(address(vault), HYPE_TOKEN, 100e8);
        vm.expectRevert(IOpenVault.NotEmergency.selector);
        vault.sellUntrackedSpot(HYPE_TOKEN, HYPE_SPOT);
        vm.prank(leader);
        vault.triggerEmergency(0, new uint32[](0), new uint32[](0), new uint64[](0));
        vault.sellUntrackedSpot(HYPE_TOKEN, HYPE_SPOT);
        vm.expectRevert();
        vault.sellUntrackedSpot(HYPE_TOKEN, HYPE_SPOT);
        vm.warp(block.timestamp + vault.EMERGENCY_STEP_DELAY());
        vault.sellUntrackedSpot(HYPE_TOKEN, HYPE_SPOT);
    }
}
