// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {IOpenVault} from "../../src/interfaces/IOpenVault.sol";
import {NO_EXPOSURE_CAP_BPS} from "../../src/types/Constants.sol";
import {TradingMode, VaultParams} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @notice Review 11, R11-2: the QueueOwed gate (`OpenVaultOps._requireQueueCovered`) is skipped whenever
///         `lastFundsRequestBlock == block.number`, on the reasoning that the request in that block asked the queue's
///         USDC back before the order. But the leader's own `withdrawFromCore(usd)` sets the same flag for any
///         amount, 1 unit included, and asks nothing for the queue. So: `withdrawFromCore(1)` + `placeOrder` in one
///         block opens with the margin the queue is owed, which the gate alone refuses in the next block. Setup as
///         QueueOwed.t.sol (strict, no exposure cap, 4.5x at 5x so the free margin after the closes is the leaver's).
contract R11_QueueOwedBypassTest is VaultTestBase {
    uint64 internal constant PX = 25e8;
    /// @dev A second listed perp, so the leader's new positions do not touch the market Mallory's closes are read
    ///      from (see R11_FillReadFromPositions for what they would do to that reading).
    uint32 internal constant OTHER = HYPE_PERP + 1;
    address internal mallory = makeAddr("mallory");
    OpenVault internal vault;

    function setUp() public override {
        super.setUp();
        VaultParams memory p = _params(TradingMode.Strict);
        p.performanceFeeBps = 0;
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
        _approveVault(vault, mallory);
        _deposit(vault, mallory, 18_000e6);
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.forcePerpLeverage(address(vault), HYPE_PERP, 5);
        _openLong(vault, HYPE_PERP, HYPE_ORACLE_RAW, 26e8, 3600e8);
        _nextBlocks(_creditBlocks() + 1);
    }

    function _coreFree() internal view returns (uint256) {
        PrecompileLib.SpotBalance memory spot = PrecompileLib.spotBalance(address(vault), 0);
        return (spot.total > spot.hold ? spot.total - spot.hold : 0) / 100 + PrecompileLib.withdrawable(address(vault));
    }

    function _missing() internal view returns (uint256) {
        uint256 cash = usdc.balanceOf(address(vault));
        return vault.totalOwed() > cash ? vault.totalOwed() - cash : 0;
    }

    /// One block, many opening orders each at the order cap (50% of A, which leaves the owed USDC out): each is
    /// checked against the same block-start reading and passes while `free >= missing + its margin`; together they
    /// take the queue's USDC. Then, with the gate now refusing every opening order, the leader's `withdrawFromCore(1)`
    /// flags the block and the next order passes untested.
    function test_R11_2_sameBlockOrdersThenWithdrawFromCoreOneUnit_openOnTheQueuesMargin() public {
        uint256 shares = vault.balanceOf(mallory);
        vm.prank(mallory);
        uint256 id = vault.withdraw(shares, 0, 200, new uint32[](0));
        _nextBlocks(2);
        uint256 missing = _missing();
        uint256 free = _coreFree();
        assertGe(free, missing, "her closes freed what she is owed");
        emit log_named_uint("queue owed beyond HyperEVM", missing);
        emit log_named_uint("free on HyperCore (the queue's plus the stayers' free margin)", free);

        // (a) Twenty orders at the cap in one block: each alone within the stayers' free margin at 5x.
        uint64 size = uint64(uint256(vault.netAssets()) * 4900 / 10_000 * 1e8 / 25e6);
        uint256 sent;
        for (uint256 i = 0; i < 20; i++) {
            vm.prank(leader);
            try vault.placeOrder(OTHER, true, PX, size, false, 3, 0) {
                sent++;
            } catch (bytes memory err) {
                assertEq(bytes4(err), IOpenVault.QueueOwed.selector);
                break;
            }
        }
        emit log_named_uint("opening orders accepted in one block", sent);
        _nextBlocks(1);
        emit log_named_uint("free after they landed", _coreFree());
        assertEq(sent, 20, "every one passed: the gate reads one block-start state for all of them");
        assertLt(_coreFree(), missing, "together they used the queue's USDC");

        // Control: now the gate refuses any opening order.
        uint256 missingNow = _missing();
        vm.prank(leader);
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.QueueOwed.selector, missingNow));
        vault.placeOrder(OTHER, true, PX, size, false, 3, 0);

        // (b) The leader asks 1 unit (0.000001 USDC) back; the same order in the same block is not checked.
        vm.prank(leader);
        vault.withdrawFromCore(1);
        assertEq(vault.lastFundsRequestBlock(), block.number);
        vm.prank(leader);
        vault.placeOrder(OTHER, true, PX, size, false, 3, 0);
        _nextBlocks(1);
        emit log_named_uint("free after the unchecked order", _coreFree());

        // Consequence: processing pulls only what is free; Mallory stays short until the leader closes or the vault
        // is stopped as overdue a day later (the design's backstop).
        _nextBlocks(_creditBlocks());
        vm.prank(keeper);
        vault.processWithdrawal(id);
        _nextBlocks(2);
        vm.prank(keeper);
        vault.processWithdrawal(id);
        assertTrue(vault.withdrawal(id).resolved, "resolved (her closes filled)");
        assertFalse(vault.withdrawal(id).paid, "not paid: the margin is in the leader's new positions");
        emit log_named_uint("Mallory owed (6 dec)", vault.withdrawal(id).assets);
        emit log_named_uint("still short on HyperEVM", _missing());
        vm.warp(block.timestamp + vault.WITHDRAWAL_GRACE() + 1);
        _nextBlocks(1);
        vm.prank(keeper);
        vault.triggerEmergency(id, new uint32[](0), new uint32[](0), new uint64[](0));
        assertTrue(vault.emergency(), "the backstop: anyone stops the vault for the overdue withdrawal");
    }
}
