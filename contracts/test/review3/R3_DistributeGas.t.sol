// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {ManyMarketsGasBase} from "../utils/ManyMarketsGasBase.sol";

/// @notice Review 3: chain-gas estimate (the M9 method, ManyMarketsGasBase) of the first `distribute` call after a stop
///         in the M9 vault (67 listed, 22 perps + 8 tokens held, 7 HIP-3 dexes with USDC), when that call also settles
///         ON_THE_SIDE (3) outstanding holds (RA-4) and pays MAX_PER_CALL (10) queued withdrawals: the case the RA-4 gas
///         note ("settling 3 holds adds about 0.4M at most") did not measure together with the first round's walks.
contract R3DistributeGasTest is ManyMarketsGasBase {
    /// @dev A small HyperEVM block (knowledge W9).
    uint256 internal constant SMALL_BLOCK = 3_000_000;

    /// @notice Three holds, ten queued withdrawals and a stop (`_holdsAndQueueThenStop`): the first `distribute(1)`
    ///         settles the three holds, pays ten withdrawals, walks every dex and token for the first round
    ///         (`onlyDust`), asks HyperCore for its USDC (sweeping the 7 HIP-3 dexes) and pays one holder.
    function test_R3_firstDistributeWithHoldsAndQueue_gas() public {
        _holdsAndQueueThenStop();
        for (uint32 i = 0; i < OPEN_PERPS; i++) {
            assertEq(PrecompileLib.position(address(vault), perps[i]).szi, 0, "closed by the stop");
        }
        _nextBlocks(_creditBlocks() + 1);
        // (Alice's three were paid by the queue's deposits, which pay waiting withdrawals first; their holds wait.)
        uint256 head = vault.payHead();
        assertGe(vault.nextWithdrawalId() - head, 10, "ten or more wait");

        (uint256 chain,) =
            _estimate("distribute(1): 3 holds, 10 payments, first round", keeper, abi.encodeCall(vault.distribute, (1)));
        assertEq(vault.totalHeld(), 0, "the three holds settled");
        assertEq(vault.payHead(), head + 10, "ten paid");
        assertGt(vault.paidPerShare(), 0, "first round started");
        emit log_named_uint("first distribute, chain gas (estimate)", chain);
        assertLe(chain, CHAIN_BUDGET, "within the 2.5M budget the M9 tests hold every call to");
        assertLt(chain, SMALL_BLOCK, "fits a 3M small block");
    }

    /// @notice I-2: the worst `distribute` this scenario can build: the first call after the stop settles three holds
    ///         (none measured: the stop spoiled their windows, so no positions walk), pays ten queued withdrawals,
    ///         walks every dex and token for the first round (`onlyDust`), asks HyperCore for its USDC and, short of
    ///         it, sweeps all 7 HIP-3 dexes (7 more reads and CoreWriter actions), and pays one holder.
    function test_fixed_I2_distributeWithHip3SweepsFits() public {
        _holdsAndQueueThenStop();
        // Free USDC on every HIP-3 dex, and too little on the main dex and spot for the request: every dex is swept.
        for (uint32 dex = 1; dex <= HIP3_DEXES; dex++) {
            CoreSimulatorLib.forcePerpBalance(address(vault), dex, 50e6);
        }
        _nextBlocks(_creditBlocks() + 1);
        uint256 head = vault.payHead();
        (uint256 chain,) =
            _estimate("distribute(1): 3 holds, 10 payments, 7 sweeps", keeper, abi.encodeCall(vault.distribute, (1)));
        assertEq(vault.totalHeld(), 0, "the three holds settled");
        assertEq(vault.payHead(), head + 10, "ten paid");
        emit log_named_uint("worst distribute, chain gas (estimate)", chain);
        assertLe(chain, CHAIN_BUDGET, "within 2.5M");
    }

    /// @notice I-1: a `processWithdrawal` for a withdrawal with nothing of its own to close, while another round is
    ///         partly sent, is redirected to that round's next chunk: it now pays at most ON_THE_SIDE (3) queued
    ///         withdrawals before the chunk (it paid up to MAX_PER_CALL, 10, then sent the chunk).
    function test_fixed_I1_redirectedProcessWithdrawalPaysThreeAndFits() public {
        uint256 shares = vault.balanceOf(alice) / 10;
        vm.prank(alice);
        uint256 id = vault.withdraw(shares, 0, new uint32[](0));
        // A quiet account early in an hour: the round takes its baseline and its first chunk goes out.
        _nextBlocks(_creditBlocks() + 2);
        vm.warp((block.timestamp / 1 hours + 1) * 1 hours + 60);
        vm.prank(keeper);
        vault.closeFor(id, new uint32[](0));
        (uint32 walked,) = vault.closedInRound(id, perps[0]);
        assertEq(walked, 1, "Alice's round partly sent");
        _queue(10);
        uint256 head = vault.payHead();
        uint256 last = vault.nextWithdrawalId() - 1;
        // Enough on HyperEVM for nine of the ten: the tenth is short, so the call closes (redirected to Alice's round).
        uint256 nine = vault.withdrawal(last - 1).cumAssets - vault.cumPaid();
        deal(address(usdc), address(vault), nine);
        (uint256 chain,) = _estimate(
            "processWithdrawal redirected: pays 3, sends a chunk",
            keeper,
            abi.encodeCall(vault.processWithdrawal, (last, new uint32[](0)))
        );
        assertLe(vault.payHead() - head, 3, "at most ON_THE_SIDE payments");
        assertGt(vault.payHead(), head, "pays some");
        (walked,) = vault.closedInRound(id, perps[8]);
        assertEq(walked, 1, "and sent Alice's next chunk");
        emit log_named_uint("redirected processWithdrawal, chain gas (estimate)", chain);
        assertLe(chain, CHAIN_BUDGET, "within 2.5M");
    }

    /// @dev Three withdrawals of Alice's hold back a closing cost (their rounds wait: 30 active markets) and ten small
    ///      ones wait for USDC, with enough on HyperEVM for everything owed and a first round; the leader stops the
    ///      vault and anyone's steps close everything.
    function _holdsAndQueueThenStop() internal {
        for (uint256 k = 0; k < 3; k++) {
            uint256 shares = vault.balanceOf(alice) / 10;
            vm.prank(alice);
            vault.withdraw(shares, 0, new uint32[](0));
        }
        assertGt(vault.totalHeld(), 0, "three holds outstanding");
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
