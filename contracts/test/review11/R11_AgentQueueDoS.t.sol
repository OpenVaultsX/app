// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {IOpenVault} from "../../src/interfaces/IOpenVault.sol";
import {TradingMode, VaultParams} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @notice Review 11, R11-1: an Agent-mode withdrawal whose closing round has to wait for the one ahead stores the
///         market list its owner gave (`_queuedMarkets`) and the list is checked only when the round is sent
///         (`_sendRound`: `MarketsNotSorted`, one position read per entry). A depositor who makes two requests in a
///         row, the second with an unsorted list, leaves a round at the head of the queue that every
///         `processWithdrawal` reverts on: no later round is ever sent, no later withdrawal resolves, and the overdue
///         stop needs a *resolved* withdrawal, so only the leader can end it (stop + distribution).
contract R11_AgentQueueDoSTest is VaultTestBase {
    address internal mallory = makeAddr("mallory");
    address internal mallory2 = makeAddr("mallory2");
    OpenVault internal vault;

    function setUp() public override {
        super.setUp();
        VaultParams memory p = _params(TradingMode.Agent);
        p.performanceFeeBps = 0;
        vault = _createVault(p);
        _fund(mallory, 100_000e6);
        _fund(mallory2, 100_000e6);
        _approveVault(vault, mallory);
        _approveVault(vault, mallory2);
        _deposit(vault, alice, 10_000e6);
        _deposit(vault, bob, 10_000e6);
        _deposit(vault, mallory, 100e6);
        _deposit(vault, mallory2, 100e6);
        // The key is long 2,000 HYPE at 25 (50,000 USD) at 5x.
        _openLong(vault, HYPE_PERP, HYPE_ORACLE_RAW, 26e8, 2000e8);
        _nextBlocks(_creditBlocks() + 1);
        assertEq(PrecompileLib.position(address(vault), HYPE_PERP).szi, 200_000, "long open");
    }

    function _hype() internal pure returns (uint32[] memory m) {
        m = new uint32[](1);
        m[0] = HYPE_PERP;
    }

    function _unsorted() internal pure returns (uint32[] memory m) {
        m = new uint32[](2);
        m[0] = HYPE_PERP + 1;
        m[1] = HYPE_PERP;
    }

    function _process(uint256 id) internal returns (bool ok, bytes memory err) {
        vm.prank(keeper);
        (ok, err) = address(vault).call(abi.encodeCall(OpenVault.processWithdrawal, (id)));
    }

    /// Mallory's first request (any account) sends its round; her second, made while the first is unresolved, has
    /// to wait and stores its unsorted list unchecked. From then on every processWithdrawal reverts; Alice's later
    /// request never gets its round out; nobody can stop the vault as overdue.
    function test_R11_1_unsortedQueuedList_freezesEveryLaterWithdrawal() public {
        // 1. A round out and unread (resolved only coreCreditBlocks later).
        uint256 first = _requestWithdrawal(vault, mallory2, vault.balanceOf(mallory2), _hype());
        assertFalse(vault.withdrawal(first).resolved, "the first round is out and unread");

        // 2. The poison: a request whose round must wait (the one ahead is unresolved), with an unsorted list. The
        //    call succeeds: the list is stored, not checked.
        uint256 poison = _requestWithdrawal(vault, mallory, vault.balanceOf(mallory), _unsorted());
        assertFalse(vault.withdrawal(poison).resolved);
        assertEq(vault.withdrawal(poison).sentBlock, 0, "its round waits");

        // 3. The first resolves and is paid by the next call; the poison's round is next and reverts every call.
        _settle(vault);
        (bool ok, bytes memory err) = _process(first);
        assertTrue(ok, "the call that resolves and pays the first one goes through");
        assertTrue(vault.withdrawal(first).resolved && vault.withdrawal(first).paid, "the first one is paid");
        (ok, err) = _process(first);
        assertFalse(ok, "processing reverts on the poisoned round");
        assertEq(bytes4(err), IOpenVault.MarketsNotSorted.selector);

        // Alice (an honest depositor) requests: accepted, her round waits behind the poison.
        uint256 aliceShares = vault.balanceOf(alice);
        uint256 aliceId = _requestWithdrawal(vault, alice, aliceShares, _hype());
        assertEq(vault.withdrawal(aliceId).sentBlock, 0, "Alice's round waits behind the poison");
        assertGt(vault.totalOwed(), 0);

        // 4. Nothing anyone calls moves the queue: processing reverts on the poison for every id; a deposit pays
        //    nothing (the head is unresolved); Alice's shares are burned and her USDC is not coming.
        _settle(vault);
        (ok,) = _process(aliceId);
        assertFalse(ok);
        (ok,) = _process(poison);
        assertFalse(ok);
        _deposit(vault, bob, 100e6);
        assertFalse(vault.withdrawal(aliceId).resolved, "Alice never resolves");
        assertEq(vault.balanceOf(alice), 0, "her shares are gone");
        assertEq(usdc.balanceOf(alice), 100_000e6 - 10_000e6, "and she has not been paid");

        // 5. A day later: the overdue stop needs a resolved withdrawal, and none behind the head ever is.
        vm.warp(block.timestamp + vault.WITHDRAWAL_GRACE() + 1);
        _nextBlocks(1);
        for (uint256 id = 0; id < vault.nextWithdrawalId(); id++) {
            vm.prank(keeper);
            vm.expectRevert(IOpenVault.EmergencyConditionNotMet.selector);
            vault.triggerEmergency(id, new uint32[](0), new uint32[](0), new uint64[](0));
        }
        assertFalse(vault.emergency(), "nobody but the leader can end it");
        emit log_named_uint("USDC owed and frozen (6 dec)", vault.totalOwed());
        emit log_named_uint("Alice's shares burned, unpaid", aliceShares);

        // 6. Only the leader's stop frees the queue: the stop cancels both rounds and the distribution pays everyone.
        vm.prank(leader);
        vault.triggerEmergency(0, _hype(), new uint32[](0), new uint64[](0));
        _distributeAll(vault, 10);
        assertGt(usdc.balanceOf(alice), 100_000e6 - 10_000e6, "paid only by the stop's distribution");
    }

    /// The same freeze with a list that is sorted but too long to send in any block (one position read per entry):
    /// the griefer pays the storage once, every later call runs out of gas on it.
    function test_R11_1_hugeSortedQueuedList_roundCannotBeSentInABlock() public {
        uint256 first = _requestWithdrawal(vault, mallory2, vault.balanceOf(mallory2), _hype());
        assertFalse(vault.withdrawal(first).resolved);

        uint32 n = 4000;
        uint32[] memory list = new uint32[](n);
        for (uint32 i = 0; i < n; i++) {
            list[i] = 1000 + i; // sorted, all distinct, all flat for the vault
        }
        uint256 malloryShares = vault.balanceOf(mallory);
        vm.prank(mallory);
        uint256 gasBefore = gasleft();
        uint256 poison = vault.withdraw(malloryShares, 0, WITHDRAW_SLIPPAGE_BPS, list);
        emit log_named_uint("griefer's gas to store the list", gasBefore - gasleft());
        assertEq(vault.withdrawal(poison).sentBlock, 0, "waits");

        _settle(vault);
        vm.prank(keeper);
        vault.processWithdrawal(first); // resolves and pays the first; the poison's round is next
        assertTrue(vault.withdrawal(first).paid);
        vm.prank(keeper);
        gasBefore = gasleft();
        vault.processWithdrawal(first);
        uint256 used = gasBefore - gasleft();
        emit log_named_uint("gas of the processWithdrawal that sends the queued round (simulator precompiles)", used);
        // The simulator's precompile reads are cheaper than HyperCore's (2000 + 65 per byte, knowledge P3): the
        // chain figure is higher. Even here the call is far past a small block (3M) and a big one (30M).
        assertGt(used, 30_000_000, "cannot be sent in any HyperEVM block");
    }
}
