// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {ManyMarketsGasBase} from "../utils/ManyMarketsGasBase.sol";

/// @notice Review 3: chain-gas estimate (the M9 method, ManyMarketsGasBase) of the first `distribute` call after a stop
///         in the M9 vault (67 listed, 22 perps + 8 tokens held, 7 HIP-3 dexes with USDC), when that call also cancels
///         three withdrawals the stop found unresolved and pays MAX_PER_CALL (10) queued withdrawals, together with the
///         first round's walks.
contract R3DistributeGasTest is ManyMarketsGasBase {
    /// @dev A small HyperEVM block (knowledge W9).
    uint256 internal constant SMALL_BLOCK = 3_000_000;

    /// @notice Three unresolved withdrawals, ten queued ones and a stop (`_pendingAndQueueThenStop`): the first
    ///         `distribute(1)` cancels the three, pays ten withdrawals, walks every dex and token for the first round
    ///         (`onlyDust`), asks HyperCore for its USDC (sweeping the 7 HIP-3 dexes) and pays one holder.
    function test_R3_firstDistributeWithPendingAndQueue_gas() public {
        _pendingAndQueueThenStop();
        for (uint32 i = 0; i < OPEN_PERPS; i++) {
            assertEq(PrecompileLib.position(address(vault), perps[i]).szi, 0, "closed by the stop");
        }
        _nextBlocks(_creditBlocks() + 1);
        uint256 head = vault.payHead();
        assertGe(vault.nextWithdrawalId() - head, 10, "ten or more wait");
        assertEq(vault.pendingWithdrawals(), 3, "three unresolved");

        (uint256 chain,) = _estimate(
            "distribute(1): 3 cancellations, 10 payments, first round", keeper, abi.encodeCall(vault.distribute, (1))
        );
        assertEq(vault.pendingWithdrawals(), 0, "the three cancelled");
        // MAX_PER_CALL ids walked: the three cancelled (resolved to nothing) and seven paid.
        assertEq(vault.payHead(), head + 10, "ten walked");
        assertGt(vault.paidPerShare(), 0, "first round started");
        emit log_named_uint("first distribute, chain gas (estimate)", chain);
        assertLe(chain, CHAIN_BUDGET, "within the 2.5M budget the M9 tests hold every call to");
        assertLt(chain, SMALL_BLOCK, "fits a 3M small block");
    }

    /// @notice I-2: the worst `distribute` this scenario can build: the first call after the stop cancels three
    ///         withdrawals (no positions walk: a cancellation after a stop reads nothing), pays ten queued withdrawals,
    ///         walks every dex and token for the first round (`onlyDust`), asks HyperCore for its USDC and, short of
    ///         it, sweeps all 7 HIP-3 dexes (7 more reads and CoreWriter actions), and pays one holder.
    function test_fixed_I2_distributeWithHip3SweepsFits() public {
        _pendingAndQueueThenStop();
        // Free USDC on every HIP-3 dex, and too little on the main dex and spot for the request: every dex is swept.
        for (uint32 dex = 1; dex <= HIP3_DEXES; dex++) {
            CoreSimulatorLib.forcePerpBalance(address(vault), dex, 50e6);
        }
        _nextBlocks(_creditBlocks() + 1);
        uint256 head = vault.payHead();
        (uint256 chain,) = _estimate(
            "distribute(1): 3 cancellations, 10 payments, 7 sweeps", keeper, abi.encodeCall(vault.distribute, (1))
        );
        assertEq(vault.pendingWithdrawals(), 0, "the three cancelled");
        assertEq(vault.payHead(), head + 10, "ten walked");
        emit log_named_uint("worst distribute, chain gas (estimate)", chain);
        assertLe(chain, CHAIN_BUDGET, "within 2.5M");
    }

    /// @notice I-1: a `processWithdrawal` for a withdrawal with nothing of its own to close, while another round is
    ///         partly sent, is redirected to that round's next chunk: it pays at most ON_THE_SIDE (3) queued
    ///         withdrawals after the chunk (it paid up to MAX_PER_CALL, 10, then sent the chunk).
    function test_fixed_I1_redirectedProcessWithdrawalPaysThreeAndFits() public {
        // Ten small withdrawals wait for USDC first (a withdrawal is refused while a round is partly out).
        _queue(10);
        uint256 shares = vault.balanceOf(alice) / 10;
        vm.prank(alice);
        uint256 id = vault.withdraw(shares, 0, WITHDRAW_SLIPPAGE_BPS, new uint32[](0));
        _nextBlocks(1);
        vm.prank(keeper);
        vault.processWithdrawal(id);
        (uint256 open, uint32 walked,) = vault.openRound();
        assertEq(open, id + 1, "Alice's round partly sent");
        assertEq(walked, 8);
        uint256 head = vault.payHead();
        uint256 last = vault.nextWithdrawalId() - 1;
        // Enough on HyperEVM for nine of the ten: the tenth is short, so the call closes (redirected to Alice's round).
        uint256 nine = vault.withdrawal(last - 1).cumAssets - vault.cumPaid();
        deal(address(usdc), address(vault), nine);
        (uint256 chain,) = _estimate(
            "processWithdrawal redirected: sends a chunk, pays 3",
            keeper,
            abi.encodeCall(vault.processWithdrawal, (last))
        );
        assertLe(vault.payHead() - head, 3, "at most ON_THE_SIDE payments");
        assertGt(vault.payHead(), head, "pays some");
        (open, walked,) = vault.openRound();
        assertTrue(open == id + 1 && walked > 8, "and sent Alice's next chunk");
        emit log_named_uint("redirected processWithdrawal, chain gas (estimate)", chain);
        assertLe(chain, CHAIN_BUDGET, "within 2.5M");
    }

    /// @dev Three withdrawals of Alice's wait for their rounds (30 active markets: more than one call, none sent yet)
    ///      and ten small ones wait for USDC, with enough on HyperEVM for everything owed and a first round; the
    ///      leader stops the vault and anyone's steps close everything.
    function _pendingAndQueueThenStop() internal {
        for (uint256 k = 0; k < 3; k++) {
            uint256 shares = vault.balanceOf(alice) / 10;
            vm.prank(alice);
            vault.withdraw(shares, 0, WITHDRAW_SLIPPAGE_BPS, new uint32[](0));
        }
        assertEq(vault.pendingWithdrawals(), 3, "three unresolved");
        _queue(10);
        deal(address(usdc), address(vault), vault.totalOwed() + 5000e6);

        _stop(vault);
        for (uint256 step = 0; step < 6; step++) {
            for (uint256 c = 0; c < 4; c++) {
                vm.prank(keeper);
                try vault.emergencyClose(new uint32[](0)) {} catch {}
            }
            _nextBlocks(2);
            vm.warp(block.timestamp + vault.EMERGENCY_STEP_DELAY());
        }
        for (uint32 i = 0; i < HELD_SPOTS; i++) {
            // The simulator rests spot IOCs instead of filling them; the stop's sales are taken as filled, leaving
            // 5 USD of whole lots of each token (under the minimum: dust, but `onlyDust` prices it at the oracle).
            CoreSimulatorLib.forceSpotBalance(address(vault), FIRST_SPOT + i, 0.2e8);
        }
    }

    /// @dev `count` withdrawals wait for USDC (ManyMarketsGasBase._queueWithdrawals); HyperEVM holds none.
    function _queue(uint256 count) internal {
        _queueWithdrawals(count);
        _nextBlocks(_creditBlocks() + 1);
    }
}
