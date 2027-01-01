// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {ManyMarketsGasBase} from "../../utils/ManyMarketsGasBase.sol";

/// @notice Review 3: chain-gas estimate (the M9 method, ManyMarketsGasBase) of the first `distribute` call after a stop
///         in the M9 vault (67 listed, 22 perps + 8 tokens held, 7 HIP-3 dexes with USDC), when that call also pays
///         MAX_PER_CALL (10) queued withdrawals, together with the first round's walks.
contract DistributeGasRegressionTest is ManyMarketsGasBase {
    /// @dev A small HyperEVM block (knowledge W9).
    uint256 internal constant SMALL_BLOCK = 3_000_000;

    /// @notice Thirteen queued withdrawals and a stop (`_pendingAndQueueThenStop`): the first `distribute(1)` pays ten
    ///         withdrawals, walks every dex and token for the first round (`onlyDust`), asks HyperCore for its USDC
    ///         (sweeping the 7 HIP-3 dexes) and pays one holder.
    function test_R3_firstDistributeWithPendingAndQueue_gas() public {
        _pendingAndQueueThenStop();
        for (uint32 i = 0; i < OPEN_PERPS; i++) {
            assertEq(PrecompileLib.position(address(vault), perps[i]).szi, 0, "closed by the stop");
        }
        _nextBlocks(_creditBlocks() + 1);
        uint256 head = vault.payHead();
        assertGe(vault.nextWithdrawalId() - head, 10, "ten or more wait");

        // (The queue pays nothing after the stop: the shares in it are paid as their holders', round by round.)
        (uint256 chain,) =
            _estimate("distribute(1): first round, one holder", keeper, abi.encodeCall(vault.distribute, (1)));
        assertEq(vault.payHead(), head, "the queue stands");
        assertGt(vault.paidPerShare(), 0, "first round started");
        emit log_named_uint("first distribute, chain gas (estimate)", chain);
        assertLe(chain, CHAIN_BUDGET, "within the 2.5M budget the M9 tests hold every call to");
        assertLt(chain, SMALL_BLOCK, "fits a 3M small block");
    }

    /// @notice I-2: the worst `distribute` this scenario can build: the first call after the stop pays ten queued
    ///         withdrawals, walks every dex and token for the first round (`onlyDust`), asks HyperCore for its USDC
    ///         and, short of it, sweeps all 7 HIP-3 dexes (7 more reads and CoreWriter actions), and pays one holder.
    function test_fixed_I2_distributeWithHip3SweepsFits() public {
        _pendingAndQueueThenStop();
        // Free USDC on every HIP-3 dex, and too little on the main dex and spot for the request: every dex is swept.
        for (uint32 dex = 1; dex <= HIP3_DEXES; dex++) {
            CoreSimulatorLib.forcePerpBalance(address(vault), dex, 50e6);
        }
        _nextBlocks(_creditBlocks() + 1);
        uint256 head = vault.payHead();
        (uint256 chain,) =
            _estimate("distribute(1): 10 payments, 7 sweeps", keeper, abi.encodeCall(vault.distribute, (1)));
        assertEq(vault.payHead(), head, "the queue stands: its shares are paid as their holders'");
        emit log_named_uint("worst distribute, chain gas (estimate)", chain);
        assertLe(chain, CHAIN_BUDGET, "within 2.5M");
    }

    /// @notice I-1: a `processWithdrawal` while a round is partly sent goes on with that round's next chunk and pays
    ///         at most ON_THE_SIDE (3) queued withdrawals with it.
    function test_fixed_I1_redirectedProcessWithdrawalPaysThreeAndFits() public {
        // Ten small withdrawals wait for USDC first; Alice's 60% is more than the free USDC covers, so a round goes out.
        _queue(10);
        uint256 shares = vault.balanceOf(alice) * 6 / 10;
        vm.prank(alice);
        uint256 id = vault.withdraw(shares, 0, new uint32[](0));
        _nextBlocks(1);
        vm.prank(keeper);
        vault.processWithdrawal(id, new uint32[](0));
        (uint256 open, uint32 walked,) = vault.openRound();
        assertGt(open, 0, "a round partly sent");
        assertEq(walked, 8);
        uint256 head = vault.payHead();
        uint256 last = vault.nextWithdrawalId() - 1;
        // Enough on HyperEVM for nine of the ten (equal records): the tenth is short, so the call closes too.
        uint256 nine = vault.queueNeed() * 9 / 10;
        deal(address(usdc), address(vault), nine);
        (uint256 chain,) = _estimate(
            "processWithdrawal redirected: sends a chunk, pays 3",
            keeper,
            abi.encodeCall(vault.processWithdrawal, (last, new uint32[](0)))
        );
        // (A strict call that sends a chunk prices nothing and pays nothing: the walk and the chunk would not fit a
        // small block together; the call after the round pays.)
        assertEq(vault.payHead(), head, "pays nothing with the chunk");
        (open, walked,) = vault.openRound();
        assertTrue(open != 0 && walked > 8, "and sent the round's next chunk");
        emit log_named_uint("redirected processWithdrawal, chain gas (estimate)", chain);
        assertLe(chain, CHAIN_BUDGET, "within 2.5M");
    }

    /// @dev Three withdrawals of Alice's and ten small ones wait for USDC, with enough on HyperEVM for everything owed
    ///      and a first round; the leader stops the vault and anyone's steps close everything.
    function _pendingAndQueueThenStop() internal {
        for (uint256 k = 0; k < 3; k++) {
            uint256 shares = vault.balanceOf(alice) / 10;
            vm.prank(alice);
            vault.withdraw(shares, 0, new uint32[](0));
        }
        _queue(10);
        deal(address(usdc), address(vault), vault.queueNeed() + 5000e6);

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
