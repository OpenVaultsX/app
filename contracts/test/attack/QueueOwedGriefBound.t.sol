// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {IOpenVault} from "../../src/interfaces/IOpenVault.sol";
import {TradingMode} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @notice Review 22 (a74c3b6): the R21 rule "while `queueNeed > _cash()` the key only reduces" as seen by an
///         outsider who wants the leader frozen, and the legitimate flows around it.
///         - R22-1 (Low, quantified): a holder can freeze every opening order and USDC move of the leader for the
///           block of each of their withdrawals, however much USDC is free on HyperCore (before R21 the R12-5 gate
///           let a well-margined vault open). The freeze is bounded: the request lands a block later, the cash then
///           covers the need and the leader opens again before the keeper pays; each cycle costs the griefer a
///           withdrawal's close fee and gas, and a new cycle needs shares not yet in the queue.
///         - Held: a covered queue (need <= cash) never gates; a closing round's reduce-only IOCs go out while the
///           leader is gated, the leader's own reduce-only order goes too, and once the round's USDC lands and the
///           queue is paid the leader opens again.
contract QueueOwedGriefBoundTest is VaultTestBase {
    function setUp() public override {
        super.setUp();
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
    }

    function _missing(OpenVault vault) internal view returns (uint256) {
        uint256 cash = vault.idleAssets();
        return vault.queueNeed() > cash ? vault.queueNeed() - cash : 0;
    }

    function _openIoc(OpenVault vault) internal {
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, true, 25e8, 1e8, false, 3, 0);
    }

    /// R22-1 (Low): bob withdraws a tenth of his holding ahead of the leader in a block; the leader's opening order
    /// reverts `QueueOwed` that block although HyperCore holds thousands of free USDC. Next block the request has
    /// landed and the leader opens again, before anyone pays bob. Five cycles: five blocks lost, one per withdrawal.
    function test_accepted_R22_1_oneBlockOfFreezePerWithdrawal_whileCoreIsFlush() public {
        OpenVault vault = _createVault(TradingMode.Strict);
        _deposit(vault, alice, 5000e6);
        _deposit(vault, bob, 1000e6);
        assertEq(vault.idleAssets(), 0, "everything deployed (no liquidity buffer)");
        assertGt(PrecompileLib.withdrawable(address(vault)), 5000e6, "free margin on HyperCore");

        uint256 frozenBlocks;
        for (uint256 i = 0; i < 5; i++) {
            uint256 id = _requestWithdrawal(vault, bob, vault.balanceOf(bob) / 10);
            assertGt(_missing(vault), 0, "owed in the withdraw block");
            vm.prank(leader);
            vm.expectPartialRevert(IOpenVault.QueueOwed.selector);
            vault.placeOrder(HYPE_PERP, true, 25e8, 1e8, false, 3, 0);
            vm.prank(leader);
            vm.expectPartialRevert(IOpenVault.QueueOwed.selector);
            vault.moveUsdc(1e6, false);
            frozenBlocks++;
            _nextBlocks(1);
            // The request landed: the cash covers the need, the leader opens before the keeper pays.
            assertEq(_missing(vault), 0, "covered a block later");
            _openIoc(vault);
            vm.prank(keeper);
            vault.processWithdrawal(id, new uint32[](0));
            assertTrue(_paid(vault, id), "bob paid");
            _nextBlocks(1);
        }
        assertEq(frozenBlocks, 5, "one block of freeze per withdrawal");
    }

    /// Held: a queue the cash covers never gates, and the closing-round flow ends with the leader trading again.
    function test_held_coveredQueueAndClosingRound() public {
        OpenVault vault = _createVault(TradingMode.Strict);
        _deposit(vault, alice, 5000e6);
        _deposit(vault, bob, 500e6);
        // Cash on HyperEVM above bob's holding: his withdrawal is paid from it in the call, never owed.
        _keepOnEvm(vault, 600e6);
        uint256 id = _requestWithdrawal(vault, bob, vault.balanceOf(bob));
        assertTrue(_paid(vault, id), "paid from cash");
        assertEq(vault.queueNeed(), 0);
        _openIoc(vault);

        // A 3000 USDC long at 5x: alice's withdrawal is short of free margin, a closing round goes out and the
        // leader is gated (within the exposure cap, so the gate is what the opening order hits).
        _open(vault, HYPE_PERP, HYPE_ORACLE_RAW, 26e8, 120e8, true);
        uint256 aid = _requestWithdrawal(vault, alice, vault.balanceOf(alice));
        assertGt(_missing(vault), 0, "owed");
        vm.prank(leader);
        vm.expectPartialRevert(IOpenVault.QueueOwed.selector);
        vault.placeOrder(HYPE_PERP, true, 25e8, 1e8, false, 3, 0);
        // The leader's own reduce-only order goes while owed.
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, false, 25e8, 1e8, true, 3, 0);
        assertTrue(_processUntilPaid(vault, aid, new uint32[](0), 12), "alice paid by rounds and requests");
        assertEq(_missing(vault), 0);
        // The gate is open again (the smaller vault's exposure cap, not the queue, is what may stop the order now).
        vm.prank(leader);
        (bool ok, bytes memory data) =
            address(vault).call(abi.encodeCall(vault.placeOrder, (HYPE_PERP, true, 25e8, 1e8, false, 3, 0)));
        assertTrue(ok || bytes4(data) != IOpenVault.QueueOwed.selector, "not QueueOwed once paid");
    }
}
