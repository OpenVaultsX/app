// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../../src/OpenVault.sol";
import {IOpenVault} from "../../../src/interfaces/IOpenVault.sol";
import {AssetState, TradingMode, VaultParams} from "../../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../../utils/VaultTestBase.sol";

/// @notice Exposure release on cancel. A cancel sent soon after its order can run first on HyperCore and find nothing
///         (the order of actions is not documented, knowledge W8; a failed action is silent, W6), leaving the order
///         resting. If that cancel released the order's notional, resting opening orders could stack past
///         `maxExposureBps`. `cancelOrder` now releases a counted order only once it is PRUNE_FLOOR_BLOCKS blocks and
///         CANCEL_RELEASE_SECONDS old; an earlier cancel is still sent and the order stays counted until a later call.
///         A client id is used once. (The simulator ignores cancels, as HyperCore does a cancel that fails.)
contract CancelReleaseRegressionTest is VaultTestBase {
    uint8 internal constant GTC = 2;
    uint8 internal constant IOC = 3;
    uint64 internal constant PX = 24.8e8;

    function setUp() public override {
        super.setUp();
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
    }

    /// @dev A strict vault capped at 1x exposure with Alice's 10,000.
    function _vault() internal returns (OpenVault vault) {
        VaultParams memory params = _params(TradingMode.Strict);
        params.maxExposureBps = 10_000;
        vault = _createVault(params);
        _deposit(vault, alice, 10_000e6);
    }

    /// @dev Size of a resting buy at PX worth `bps` of the NAV.
    function _size(OpenVault vault, uint256 bps) internal view returns (uint64) {
        return uint64(uint256(vault.netAssets()) * bps / 10_000 * 1e10 / PX);
    }

    function _resting(OpenVault vault) internal view returns (uint32) {
        (, AssetState memory st) = vault.activeMarkets(HYPE_PERP);
        return st.resting;
    }

    /// @notice A cancel in the order's own block is sent to HyperCore but releases nothing; neither does one 29 blocks
    ///         later; the one at PRUNE_FLOOR_BLOCKS (and 30 s) releases the notional and the market's count.
    function test_cancelBeforeTheFloor_sentButKeepsTheOrderCounted() public {
        OpenVault vault = _vault();
        uint64 sz = _size(vault, 4500);
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, true, PX, sz, false, GTC, 1);
        uint256 notional = uint256(sz) * PX / 1e10;
        assertEq(vault.restingOpen(), notional);
        (uint64 placedBlock, uint64 placedAt) = vault.cloidPlaced(1);
        assertEq(placedBlock, block.number);
        assertEq(placedAt, block.timestamp);

        vm.expectEmit(true, false, false, true, CORE_WRITER);
        emit RawAction(
            address(vault), _action(HLConstants.CANCEL_ORDER_BY_CLOID_ACTION, abi.encode(HYPE_PERP, uint128(1)))
        );
        vm.prank(leader);
        vault.cancelOrder(HYPE_PERP, 1);
        assertEq(vault.restingOpen(), notional, "same block: still counted");
        assertEq(vault.restingOpenOf(1), notional);
        assertEq(_resting(vault), 1);

        _nextBlocks(vault.PRUNE_FLOOR_BLOCKS() - 1);
        vm.prank(leader);
        vault.cancelOrder(HYPE_PERP, 1);
        assertEq(vault.restingOpen(), notional, "29 blocks: still counted");

        _nextBlocks(1);
        vm.prank(leader);
        vault.cancelOrder(HYPE_PERP, 1);
        assertEq(vault.restingOpen(), 0, "released at the floor");
        assertEq(vault.restingOpenOf(1), 0);
        assertEq(_resting(vault), 0);
        // A further cancel by the same id only resends the cancel.
        vm.prank(leader);
        vault.cancelOrder(HYPE_PERP, 1);
        assertEq(vault.restingOpen(), 0);
    }

    /// @notice Both floors apply: 30 blocks within 10 s release nothing, nor do 30 s within 5 blocks.
    function test_cancelNeedsBlocksAndSeconds() public {
        OpenVault vault = _vault();
        uint64 sz = _size(vault, 4500);
        vm.startPrank(leader);
        vault.placeOrder(HYPE_PERP, true, PX, sz, false, GTC, 1);
        vault.placeOrder(HYPE_PERP, true, PX, sz, false, GTC, 2);
        uint256 counted = vault.restingOpen();

        vm.roll(block.number + 30);
        vm.warp(block.timestamp + 10);
        vault.cancelOrder(HYPE_PERP, 1);
        assertEq(vault.restingOpen(), counted, "blocks without the seconds");

        vm.roll(block.number - 25);
        vm.warp(block.timestamp + 20);
        vault.cancelOrder(HYPE_PERP, 2);
        assertEq(vault.restingOpen(), counted, "seconds without the blocks");

        vm.roll(block.number + 25);
        vault.cancelOrder(HYPE_PERP, 1);
        vault.cancelOrder(HYPE_PERP, 2);
        vm.stopPrank();
        assertEq(vault.restingOpen(), 0, "both past both floors");
    }

    /// @notice The attack the rule stops: a cancel that runs before its order (or fails) used to release the notional
    ///         at once, so the key could rest order after order past the 1x cap, each "cancelled" in its own block.
    ///         Now the early cancels keep them counted and the third order is refused.
    function test_failedEarlyCancels_cannotStackRestingOrdersPastTheCap() public {
        OpenVault vault = _vault();
        uint64 sz = _size(vault, 4500);
        vm.startPrank(leader);
        for (uint128 i = 1; i <= 2; i++) {
            vault.placeOrder(HYPE_PERP, true, PX, sz, false, GTC, i);
            vault.cancelOrder(HYPE_PERP, i);
            _nextBlocks(1);
        }
        vm.expectPartialRevert(IOpenVault.OrderTooLarge.selector);
        vault.placeOrder(HYPE_PERP, true, PX, sz, false, GTC, 3);
        // Past the floor a cancel releases one, and the next order fits.
        _nextBlocks(vault.PRUNE_FLOOR_BLOCKS());
        vault.cancelOrder(HYPE_PERP, 1);
        vault.placeOrder(HYPE_PERP, true, PX, sz, false, GTC, 3);
        vm.stopPrank();
    }

    /// @notice A client id is used once, released or not, resting or IOC, on any market.
    function test_cloidNeverReused() public {
        OpenVault vault = _vault();
        uint64 sz = _size(vault, 1000);
        vm.startPrank(leader);
        vault.placeOrder(HYPE_PERP, true, PX, sz, false, GTC, 1);
        _nextBlocks(vault.PRUNE_FLOOR_BLOCKS());
        vault.cancelOrder(HYPE_PERP, 1);
        assertEq(vault.restingOpen(), 0, "released");
        vm.expectRevert(IOpenVault.CloidRequired.selector);
        vault.placeOrder(HYPE_PERP, true, PX, sz, false, GTC, 1);
        vm.expectRevert(IOpenVault.CloidRequired.selector);
        vault.placeOrder(HYPE_PERP, true, 25.2e8, sz, false, IOC, 1);
        // An IOC or a reduce-only order with an id uses it up too.
        vault.placeOrder(HYPE_PERP, true, 25.2e8, sz, false, IOC, 2);
        (uint64 placedBlock,) = vault.cloidPlaced(2);
        assertEq(placedBlock, block.number);
        vm.expectRevert(IOpenVault.CloidRequired.selector);
        vault.placeOrder(HYPE_PERP, true, PX, sz, false, GTC, 2);
        vault.placeOrder(HYPE_PERP, false, 25.2e8, sz, true, GTC, 3);
        vm.expectRevert(IOpenVault.CloidRequired.selector);
        vault.placeOrder(HYPE_PERP, true, PX, sz, false, GTC, 3);
        // Id 0 stays "none": IOCs without an id are not limited.
        vault.placeOrder(HYPE_PERP, true, 25.2e8, sz, false, IOC, 0);
        vault.placeOrder(HYPE_PERP, true, 25.2e8, sz, false, IOC, 0);
        vm.stopPrank();
    }
}
