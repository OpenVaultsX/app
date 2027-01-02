// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../../src/OpenVault.sol";
import {IOpenVault} from "../../../src/interfaces/IOpenVault.sol";
import {TradingMode} from "../../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../../utils/VaultTestBase.sol";

/// @notice Review 20, R20-1 (Medium): the queue's funds request sizes its two CoreWriter actions (perp to spot for
///         what spot lacks, then the whole amount spot to HyperEVM) on the balances as of the block's start (knowledge
///         P2). The trading key's `moveUsdc` (spot to perp, one unit) earlier in the same block ran first (W5: actions
///         run in order after the block), so the spot send found one unit too little and failed silently (W6), while
///         `lastFundsRequestBlock` was set all the same: no other request went out in that block. Repeated first in
///         every block it starved the queue exactly as R19-1 did, and `_overdue` still counted the free HyperCore USDC
///         as payable, so no stop. The proof of concept passed on commit 724b6d0 (alice unpaid after 20 blocks, no
///         stop a day later). Fixed: `moveUsdc` reverts `QueueOwed` while the queue needs USDC HyperEVM does not hold
///         (`queueNeed > _cash()`), as opening orders do (R12-5): the request block itself can still be broken, the
///         next block's request lands.
contract MoveUsdcBreaksRequestRegressionTest is VaultTestBase {
    function setUp() public override {
        super.setUp();
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
    }

    function _spotUsdc(OpenVault vault) internal view returns (uint256) {
        return PrecompileLib.spotBalance(address(vault), 0).total / 100;
    }

    /// @dev A strict vault with 5000 USDC of alice's on HyperCore, 1000 of it on spot for the leader to shave from.
    function _vaultWithSpotUsdc() internal returns (OpenVault vault) {
        vault = _createVault(TradingMode.Strict);
        _deposit(vault, alice, 5000e6);
        vm.prank(leader);
        vault.moveUsdc(1000e6, false);
        _nextBlocks(2);
        assertGt(_spotUsdc(vault), 900e6, "spot USDC");
    }

    /// @dev The attack's block, as the leader would play it now: the one-unit move first if the vault lets them, then
    ///      the keeper's `processWithdrawal`. Returns whether the move went through.
    function _attackBlock(OpenVault vault, uint256 id) internal returns (bool moved) {
        _nextBlocks(1);
        vm.prank(leader);
        try vault.moveUsdc(1, true) {
            moved = true;
            assertGe(vault.idleAssets(), vault.queueNeed(), "a move only once the queue's USDC is on HyperEVM");
        } catch (bytes memory reason) {
            assertEq(bytes4(reason), IOpenVault.QueueOwed.selector, "refused for the queue, not otherwise");
        }
        vm.prank(keeper);
        vault.processWithdrawal(id, new uint32[](0));
    }

    /// @notice The leader's one-unit move ahead of alice's request breaks that block's request; from the next block
    ///         the move is refused `QueueOwed`, the keeper's request lands and alice is paid within a few blocks.
    function test_R20_1_fixed_moveUsdcRefusedWhileQueueOwed_requestLands() public {
        OpenVault vault = _vaultWithSpotUsdc();
        uint256 shares = vault.balanceOf(alice);

        // The request block: the move first (the queue owes nothing yet), then alice's withdrawal.
        vm.prank(leader);
        vault.moveUsdc(1, true);
        uint256 id = _requestWithdrawal(vault, alice, shares);
        assertEq(vault.lastFundsRequestBlock(), block.number, "the queue asked HyperCore");
        _nextBlocks(1);
        assertLt(vault.idleAssets(), 1e6, "that request failed: the spot send was one unit short");

        uint256 moves;
        for (uint256 i = 0; i < 12 && !_paid(vault, id); i++) {
            if (_attackBlock(vault, id)) moves++;
        }
        assertTrue(_paid(vault, id), "paid while the leader keeps trying");
        assertLe(moves, 1, "at most the move of the block that paid, with the USDC already on HyperEVM");
        assertFalse(vault.emergency());
    }

    /// @notice The gate itself: a move in either direction reverts `QueueOwed` with what the queue lacks on HyperEVM
    ///         while a withdrawal waits for HyperCore's USDC.
    function test_R20_1_fixed_bothDirectionsRefused() public {
        OpenVault vault = _vaultWithSpotUsdc();
        vm.prank(leader);
        vault.moveUsdc(1, true);
        _requestWithdrawal(vault, alice, vault.balanceOf(alice));
        _nextBlocks(1);
        uint256 missing = vault.queueNeed() - vault.idleAssets();
        assertGt(missing, 4900e6);
        vm.prank(leader);
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.QueueOwed.selector, missing));
        vault.moveUsdc(1, true);
        vm.prank(leader);
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.QueueOwed.selector, missing));
        vault.moveUsdc(1, false);
    }

    /// @notice Control: with no withdrawal waiting, and again once the queue is paid, the leader moves USDC both ways.
    function test_R20_1_control_moveUsdcFreeWithoutAQueue() public {
        OpenVault vault = _vaultWithSpotUsdc();
        vm.prank(leader);
        vault.moveUsdc(500e6, true);
        _nextBlocks(2);
        assertLt(_spotUsdc(vault), 600e6, "moved to perp");

        uint256 id = _requestWithdrawal(vault, alice, vault.balanceOf(alice) / 2);
        _settle(vault);
        vm.prank(keeper);
        vault.processWithdrawal(id, new uint32[](0));
        assertTrue(_paid(vault, id));
        assertEq(vault.lockedShares(), 0);
        uint256 spot = _spotUsdc(vault);
        vm.prank(leader);
        vault.moveUsdc(100e6, false);
        _nextBlocks(2);
        assertEq(_spotUsdc(vault), spot + 100e6, "moved back to spot");
    }
}
