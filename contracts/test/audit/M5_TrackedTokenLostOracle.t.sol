// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {IOpenVault} from "../../src/interfaces/IOpenVault.sol";
import {TradingMode, VaultParams} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @notice Regression for audit M-5 (issue #1): a tracked spot token is valued and sold only by the oracle of one perp
///         fixed at creation, so once that oracle cannot be read the NAV counts the token at zero and nothing could
///         sell it. Now anyone sells such a token on its own book, stopped or not, through `sellUntrackedSpot`: a
///         quarter at a time, at most once a minute, banded under the highest spot price seen.
contract M5TrackedTokenLostOracleTest is VaultTestBase {
    uint64 internal constant HYPE_SPOT = 107;
    uint64 internal constant HYPE_TOKEN = 150;
    uint32 internal constant HYPE_SPOT_ASSET = 10_107;
    uint64 internal constant HYPE_SPOT_RAW = 25e6;

    OpenVault internal vault;

    function setUp() public override {
        super.setUp();
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setSpotPx(uint32(HYPE_SPOT), HYPE_SPOT_RAW);
        vm.prank(owner);
        factory.setSpotMarket(HYPE_SPOT, HYPE_PERP, true);
        _nextBlocks(1);
        VaultParams memory params = _params(TradingMode.Strict);
        params.markets = new uint32[](2);
        params.markets[0] = HYPE_PERP;
        params.markets[1] = HYPE_SPOT_ASSET;
        vault = _createVault(params);
        // The vault bought the token (a strict vault tracks a listed token from its first buy).
        vm.prank(leader);
        vault.placeOrder(HYPE_SPOT_ASSET, true, 25e8, 1e8, false, 3, 0);
        CoreSimulatorLib.forceSpotBalance(address(vault), HYPE_TOKEN, 100e8);
    }

    function _loseOracle() internal {
        vm.mockCallRevert(HLConstants.ORACLE_PX_PRECOMPILE_ADDRESS, abi.encode(uint32(HYPE_PERP)), "");
    }

    /// @notice Control: while its oracle reads, a tracked token is not sold this way before a stop (the closes sell it).
    function test_control_trackedTokenWithOracleNotSoldBeforeAStop() public {
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.SpotMismatch.selector, HYPE_TOKEN, HYPE_SPOT));
        vault.sellUntrackedSpot(HYPE_TOKEN, HYPE_SPOT);
    }

    /// @notice Fixed: with its oracle lost, the tracked token is sold before any stop, a step at a time.
    function test_fixed_trackedTokenWithLostOracleSoldBeforeAStop() public {
        _loseOracle();
        assertFalse(vault.emergency());
        vm.expectEmit(true, true, false, false, address(vault));
        emit IOpenVault.UntrackedSpotSold(keeper, HYPE_TOKEN, 0);
        vm.prank(keeper);
        vault.sellUntrackedSpot(HYPE_TOKEN, HYPE_SPOT);

        // At most once per EMERGENCY_STEP_DELAY.
        vm.prank(keeper);
        vm.expectRevert();
        vault.sellUntrackedSpot(HYPE_TOKEN, HYPE_SPOT);
        vm.warp(block.timestamp + vault.EMERGENCY_STEP_DELAY());
        vm.prank(keeper);
        vault.sellUntrackedSpot(HYPE_TOKEN, HYPE_SPOT);
    }
}
