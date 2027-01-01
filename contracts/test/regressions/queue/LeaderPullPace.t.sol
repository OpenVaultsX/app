// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../../src/OpenVault.sol";
import {IOpenVault} from "../../../src/interfaces/IOpenVault.sol";
import {TradingMode} from "../../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../../utils/VaultTestBase.sol";

/// @notice Review 19, R19-1 (Medium): the leader's `withdrawFromCore(1)` first in every block set
///         `lastFundsRequestBlock`, so every `_requestFunds` of that block (the queue's, from `withdraw`,
///         `processWithdrawal`, deposits) returned 0 and the queue was never funded from HyperCore. The overdue stop
///         did not fire either: `_overdue` counts free HyperCore USDC as payable. Fixed: the leader's `withdrawFromCore`
///         shares the FUNDS_REQUEST_DELAY pace with everyone else's, so at most one block in ten seconds carries a
///         pull (knowledge W9: 1 s small blocks) and the queue's own request goes out in any other block; the free
///         USDC `_overdue` counts as payable can then always be fetched.
contract LeaderPullPaceRegressionTest is VaultTestBase {
    function setUp() public override {
        super.setUp();
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
    }

    /// @dev The attack's block, as the leader would play it now: the pull first if the pace allows it, then the
    ///      keeper's `processWithdrawal`. Returns whether the leader's pull went out.
    function _attackBlock(OpenVault vault, uint256 id) internal returns (bool pulled) {
        _nextBlocks(1);
        vm.prank(leader);
        try vault.withdrawFromCore(1) {
            pulled = true;
        } catch (bytes memory reason) {
            assertEq(bytes4(reason), IOpenVault.NotReady.selector, "paced, not refused otherwise");
        }
        vm.prank(keeper);
        vault.processWithdrawal(id, new uint32[](0));
    }

    /// @notice The leader pulls 1 unit as often as the contract lets them and the keeper processes every block: the
    ///         queue's request goes out in the first block without a pull and the withdrawal is paid in full within
    ///         a few blocks, long before WITHDRAWAL_GRACE.
    function test_R19_1_fixed_leaderPullCannotStarveQueue() public {
        OpenVault vault = _createVault(TradingMode.Strict);
        _deposit(vault, alice, 5000e6);
        uint256 shares = vault.balanceOf(alice);
        assertGt(PrecompileLib.withdrawable(address(vault)), 5900e6, "everything is free margin on HyperCore");

        vm.prank(leader);
        vault.withdrawFromCore(1);
        uint256 id = _requestWithdrawal(vault, alice, shares);
        assertEq(_paidAssets(vault, id), 0, "nothing on HyperEVM to pay from");

        uint256 pulls;
        for (uint256 i = 0; i < 12 && !_paid(vault, id); i++) {
            if (_attackBlock(vault, id)) pulls++;
        }
        assertTrue(_paid(vault, id), "paid while the leader keeps pulling");
        assertLe(pulls, 1, "at most one pull per FUNDS_REQUEST_DELAY");
        assertFalse(vault.emergency());
    }

    /// @notice The pace itself: a second leader pull within FUNDS_REQUEST_DELAY reverts `NotReady`, and the
    ///         keeper's `processWithdrawal` in that very block asks HyperCore for the queue's USDC.
    function test_R19_1_fixed_secondPullInPaceRefusedQueueRequestGoesOut() public {
        OpenVault vault = _createVault(TradingMode.Strict);
        _deposit(vault, alice, 5000e6);
        vm.prank(leader);
        vault.withdrawFromCore(1);
        uint256 id = _requestWithdrawal(vault, alice, vault.balanceOf(alice));

        _nextBlocks(1);
        uint256 readyAt = vault.lastFundsRequestAt() + vault.FUNDS_REQUEST_DELAY();
        vm.prank(leader);
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.NotReady.selector, readyAt));
        vault.withdrawFromCore(1);
        vm.prank(keeper);
        vault.processWithdrawal(id, new uint32[](0));
        assertEq(vault.lastFundsRequestBlock(), block.number, "the queue's request went out in this block");
        assertGt(vault.lastFundsRequestAmount(), 4900e6, "for the whole request");
    }

    /// @notice Control: the leader still moves USDC back to HyperEVM whenever they like, once per pace; an outsider
    ///         still cannot before a stop.
    function test_R19_1_control_leaderPullsAtThePace() public {
        OpenVault vault = _createVault(TradingMode.Strict);
        _deposit(vault, alice, 5000e6);
        uint256 cash = vault.idleAssets();

        vm.prank(leader);
        vault.withdrawFromCore(100e6);
        vm.warp(block.timestamp + vault.FUNDS_REQUEST_DELAY());
        _nextBlocks(1);
        vm.prank(leader);
        vault.withdrawFromCore(200e6);
        _nextBlocks(2);
        assertEq(vault.idleAssets(), cash + 300e6, "both pulls landed");

        vm.warp(block.timestamp + vault.FUNDS_REQUEST_DELAY());
        vm.prank(alice);
        vm.expectRevert(IOpenVault.NotLeader.selector);
        vault.withdrawFromCore(1);
    }
}
