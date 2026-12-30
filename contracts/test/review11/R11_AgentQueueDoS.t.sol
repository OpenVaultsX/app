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

    function _duplicate() internal pure returns (uint32[] memory m) {
        m = new uint32[](2);
        m[0] = HYPE_PERP;
        m[1] = HYPE_PERP;
    }

    /// FIXED: the list is checked at the request (`_checkMarkets`: sorted, at most MAX_WITHDRAW_MARKETS, perps
    /// HyperCore knows). An unsorted list is refused there, nothing is stored, and the queue moves: the first
    /// resolves and is paid, Alice's later request waits only for her own round and is paid.
    function test_fixed_R11_1_unsortedList_refusedAtTheRequest_queueMoves() public {
        uint256 first = _requestWithdrawal(vault, mallory2, vault.balanceOf(mallory2), _hype());
        assertFalse(vault.withdrawal(first).resolved, "the first round is out and unread");

        uint256 malloryShares = vault.balanceOf(mallory);
        // (Its first entry is a perp HyperCore does not know: refused as such before the order is looked at.)
        vm.prank(mallory);
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.MarketNotAllowed.selector, uint32(HYPE_PERP + 1)));
        vault.withdraw(malloryShares, 0, WITHDRAW_SLIPPAGE_BPS, _unsorted());
        vm.prank(mallory);
        vm.expectRevert(IOpenVault.MarketsNotSorted.selector);
        vault.withdraw(malloryShares, 0, WITHDRAW_SLIPPAGE_BPS, _duplicate());
        uint32[] memory spotList = new uint32[](1);
        spotList[0] = 10_000;
        vm.prank(mallory);
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.MarketNotAllowed.selector, uint32(10_000)));
        vault.withdraw(malloryShares, 0, WITHDRAW_SLIPPAGE_BPS, spotList);
        assertEq(vault.nextWithdrawalId(), 1, "nothing stored");

        // A sorted list of known perps is kept for the round that waits, and sent by the next processing.
        uint256 queued = _requestWithdrawal(vault, mallory, malloryShares, _hype());
        assertEq(vault.withdrawal(queued).sentBlock, 0, "waits for the first to resolve");
        _settle(vault);
        (bool ok,) = _process(first);
        assertTrue(ok);
        assertTrue(vault.withdrawal(first).paid, "the first one is paid");
        (ok,) = _process(queued);
        assertTrue(ok, "processing sends the kept round");
        assertTrue(vault.withdrawal(queued).sentBlock != 0, "the queued round is out");

        uint256 aliceId = _requestWithdrawal(vault, alice, vault.balanceOf(alice), _hype());
        for (uint256 i = 0; i < 4; i++) {
            _settle(vault);
            (ok,) = _process(aliceId);
            assertTrue(ok, "every processing goes through");
        }
        assertTrue(vault.withdrawal(queued).paid && vault.withdrawal(aliceId).paid, "the queue moved to the end");
        assertEq(vault.totalOwed(), 0);
    }

    /// FIXED: a list past MAX_WITHDRAW_MARKETS is refused at the request (`TooMany`), so no kept list can outgrow a
    /// block; the cap itself fits the 2.5M budget (review10/R10_AgentWithdrawGas).
    function test_fixed_R11_1_hugeList_refusedAtTheRequest() public {
        uint256 first = _requestWithdrawal(vault, mallory2, vault.balanceOf(mallory2), _hype());
        assertFalse(vault.withdrawal(first).resolved);
        uint256 n = vault.MAX_WITHDRAW_MARKETS() + 1;
        uint32[] memory list = new uint32[](n);
        for (uint32 i = 0; i < n; i++) {
            list[i] = 1000 + i;
        }
        uint256 malloryShares = vault.balanceOf(mallory);
        vm.prank(mallory);
        vm.expectRevert(IOpenVault.TooMany.selector);
        vault.withdraw(malloryShares, 0, WITHDRAW_SLIPPAGE_BPS, list);
        assertEq(vault.nextWithdrawalId(), 1, "nothing stored");
    }
}
