// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../src/OpenVault.sol";
import {IOpenVault} from "../src/interfaces/IOpenVault.sol";
import {NO_EXPOSURE_CAP_BPS} from "../src/types/Constants.sol";
import {TradingMode, VaultParams} from "../src/types/VaultTypes.sol";
import {VaultTestBase} from "./utils/VaultTestBase.sol";

/// @notice Model A, MA-4: a leaver's closes free their USDC on HyperCore a block after the withdraw call asked for
///         what was free then; until a call pulls the rest, the free margin is the queue's. A strict vault's opening
///         order is refused while it would use it (`QueueOwed`), whichever call resolves the withdrawal (processing,
///         a deposit, another leaver's withdrawal): each of those asks HyperCore for the queue's USDC, and an order in
///         the same block runs after that request. Closing orders are never refused for it. (An API vault's key
///         trades on HyperCore directly: there the first call after the closes land pulls the USDC, and a key that
///         trades inside that block leaves the claim to the overdue stop.)
contract QueueOwedTest is VaultTestBase {
    uint64 internal constant PX = 25e8;
    uint16 internal constant BAND = 200;
    /// @dev A second listed perp: Mallory's close is out on HYPE, so the leader's orders there wait (MarketBusy).
    uint32 internal constant OTHER = HYPE_PERP + 1;

    address internal mallory = makeAddr("mallory");
    address internal dave = makeAddr("dave");
    OpenVault internal vault;

    function setUp() public override {
        super.setUp();
        VaultParams memory p = _params(TradingMode.Strict);
        p.performanceFeeBps = 0;
        // No exposure cap: with one (3x of the stayers' NAV, which leaves the owed USDC out) the cap alone refuses an
        // order that would lean on the queue's margin; the gate is what holds without it.
        p.maxExposureBps = NO_EXPOSURE_CAP_BPS;
        hyperCore.registerPerpAssetInfo(
            OTHER,
            PrecompileLib.PerpAssetInfo({
                coin: "OTHER", marginTableId: 52, szDecimals: 2, maxLeverage: 10, onlyIsolated: false
            })
        );
        p.markets = new uint32[](2);
        p.markets[0] = HYPE_PERP;
        p.markets[1] = OTHER;
        vault = _createVault(p);
        _mockOraclePx(OTHER, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setMarkPx(OTHER, HYPE_ORACLE_RAW);
        CoreSimulatorLib.forcePerpLeverage(address(vault), OTHER, 5);
        _deposit(vault, bob, 1000e6);
        _fund(mallory, 100_000e6);
        _fund(dave, 100_000e6);
        _approveVault(vault, mallory);
        _approveVault(vault, dave);
        _deposit(vault, mallory, 18_000e6);
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
        // 4.5x at 5x leverage: most of the margin in use, so the free margin after a leaver's closes is theirs.
        CoreSimulatorLib.forcePerpLeverage(address(vault), HYPE_PERP, 5);
        _openLong(vault, HYPE_PERP, HYPE_ORACLE_RAW, 26e8, 3600e8);
        _nextBlocks(_creditBlocks() + 1);
    }

    /// @dev Mallory leaves (her round goes out in the call) and her closes land a block later.
    function _malloryLeaves() internal returns (uint256 id) {
        uint256 shares = vault.balanceOf(mallory);
        vm.prank(mallory);
        id = vault.withdraw(shares, 0, BAND, new uint32[](0));
        _nextBlocks(1);
        assertFalse(vault.withdrawal(id).resolved, "not read yet");
        assertGt(vault.totalOwed(), usdc.balanceOf(address(vault)), "owed USDC still on HyperCore");
    }

    function _open(uint64 size) internal {
        vm.prank(leader);
        vault.placeOrder(OTHER, true, PX, size, false, 3, 0);
    }

    /// @dev Free USDC on HyperCore as the gate reads it: spot USDC not held plus the withdrawable perp margin.
    function _coreFree() internal view returns (uint256) {
        PrecompileLib.SpotBalance memory spot = PrecompileLib.spotBalance(address(vault), 0);
        return (spot.total > spot.hold ? spot.total - spot.hold : 0) / 100 + PrecompileLib.withdrawable(address(vault));
    }

    function test_openingOrdersStopBeforeTheyUseTheQueuesUsdc_closingAllowed() public {
        uint256 id = _malloryLeaves();
        uint256 missing = vault.totalOwed() - usdc.balanceOf(address(vault));
        assertGe(_coreFree(), missing, "her closes freed what she is owed");
        // The leader opens, order after order at the cap (each 50% of the stayers' NAV, a block apart): the orders go
        // through while the free margin covers the queue and their own margin, then QueueOwed, never past it.
        bool refused;
        for (uint256 i = 0; i < 40 && !refused; i++) {
            uint64 size = uint64(uint256(vault.netAssets()) * 4900 / 10_000 * 1e8 / 25e6);
            vm.prank(leader);
            try vault.placeOrder(OTHER, true, PX, size, false, 3, 0) {
                _nextBlocks(1);
                assertGe(_coreFree(), missing, "an opening order used the queue's USDC");
            } catch (bytes memory err) {
                assertEq(bytes4(err), IOpenVault.QueueOwed.selector, "refused for the queue, not another reason");
                refused = true;
            }
        }
        assertTrue(refused, "the gate closed before the free margin fell under the queue's need");
        assertGe(_coreFree(), missing, "the queue's USDC is still free on HyperCore");
        // A reduce-only order goes through (on a market no close is out on: HYPE is busy with Mallory's, R11-5).
        vm.prank(leader);
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.MarketBusy.selector, HYPE_PERP));
        vault.placeOrder(HYPE_PERP, false, PX, 10e8, true, 3, 0);
        vm.prank(leader);
        vault.placeOrder(OTHER, false, PX, 1e8, true, 3, 0);
        // Processing once the closes are read asks HyperCore for the USDC; an order in that block runs after the
        // request, and a block later the queue is covered on HyperEVM.
        _nextBlocks(_creditBlocks());
        vm.prank(keeper);
        vault.processWithdrawal(id);
        assertTrue(vault.withdrawal(id).resolved, "resolved by processing");
        _open(10e8);
        _nextBlocks(1);
        vm.prank(keeper);
        vault.processWithdrawal(id);
        assertTrue(vault.withdrawal(id).paid, "paid");
        _open(10e8);
    }

    function test_resolutionByADeposit_asksForTheQueuesUsdc() public {
        uint256 id = _malloryLeaves();
        _nextBlocks(_creditBlocks());
        uint256 requestBlock = block.number;
        _deposit(vault, dave, 500e6);
        assertTrue(vault.withdrawal(id).resolved, "the deposit's payments on the side resolved it");
        assertEq(vault.lastFundsRequestBlock(), requestBlock, "and asked HyperCore for what the queue needs");
        _open(40e8);
        _nextBlocks(1);
        vm.prank(keeper);
        vault.processWithdrawal(id);
        assertTrue(vault.withdrawal(id).paid, "paid");
    }

    function test_resolutionByAnotherLeaversWithdrawal_asksForTheQueuesUsdc() public {
        uint256 id = _malloryLeaves();
        _nextBlocks(_creditBlocks());
        uint256 requestBlock = block.number;
        uint256 bobShares = vault.balanceOf(bob);
        vm.prank(bob);
        uint256 bobId = vault.withdraw(bobShares, 0, BAND, new uint32[](0));
        assertTrue(vault.withdrawal(id).resolved, "Bob's request resolved Mallory's");
        assertEq(vault.lastFundsRequestBlock(), requestBlock, "and asked HyperCore for what the queue needs");
        // Bob's own round waits for Mallory's resolution; it went out in his call since hers resolved first.
        assertTrue(vault.withdrawal(bobId).sentBlock != 0 || vault.withdrawal(bobId).resolved, "Bob's round is out");
        _nextBlocks(1);
        for (uint256 i = 0; i < 3; i++) {
            _nextBlocks(_creditBlocks() + 1);
            vm.prank(keeper);
            vault.processWithdrawal(bobId);
        }
        assertTrue(vault.withdrawal(id).paid && vault.withdrawal(bobId).paid, "both paid");
        assertEq(vault.totalOwed(), 0);
    }
}
