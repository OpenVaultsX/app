// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {OpenVault} from "../../../src/OpenVault.sol";
import {ManyMarketsGasBase} from "../../utils/ManyMarketsGasBase.sol";

/// @notice Review 23, R23-1 (Low, open): a strict vault holding MAX_ACTIVE assets has a closing round partly sent
///         (`openRound`), and another holder withdraws meanwhile. `OpenVaultQueue.withdraw` then does three things in
///         one call: its own walk over all 30 assets (the exit price), the payments on the side, and the next chunk of
///         the round, because `_settleQueue` continues an open round (`due = open`) whatever `fits` says, although the
///         comment in `withdraw` leaves a round over several calls to `processWithdrawal`. The chain estimate of that
///         call is over the 2.5M budget of a small block (about 2.77M with 22 perps and 8 tokens), so while a round is
///         partly out (up to four blocks, until anyone's `processWithdrawal` finishes it) a withdrawal from such a
///         vault does not fit a small block. No money is at risk: the round ends within the credit window and the
///         withdrawal goes through afterwards. Fix: in `_settleQueue`, continue an open round only when the call may
///         send one (`due = !emergency && open && s.mayStart`); a non-fitting `withdraw` then pays on the side and
///         asks for funds, and the chunks stay with `processWithdrawal`, whose walk is the chunk alone.
/// @dev Measured as in ManyMarketsGasBase. The assertion records the finding (the estimate is over the budget); once
///      the fix is in, flip it to `assertLe` and this becomes the regression.
contract WithdrawDuringChunkedRoundTest is ManyMarketsGasBase {
    function test_open_R23_1_withdrawDuringPartlySentRoundOverTheBudget() public {
        uint256 chain = _withdrawDuringRound();
        assertGt(chain, CHAIN_BUDGET, "R23-1: a withdrawal while a round is partly out is over the small-block budget");
    }

    /// @dev The same with 30 perps and no token (the other split of MAX_ACTIVE).
    function test_open_R23_1_variant30PerpsOverTheBudget() public {
        vault = _build(30, 0);
        uint256 chain = _withdrawDuringRound();
        assertGt(chain, CHAIN_BUDGET, "R23-1 (30 perps): over the small-block budget");
    }

    /// @dev Alice's exit leaves a round partly out; Bob's withdrawal in the next block walks the 30 assets and sends
    ///      the round's next chunk. Returns the chain estimate of Bob's call.
    function _withdrawDuringRound() internal returns (uint256 chain) {
        _deposit(vault, bob, 5000e6);
        _useAllMargin(vault);

        // Alice's exit is short of free USDC: her call sends no close (30 assets need several calls), the first
        // `processWithdrawal` sends the first chunk and leaves the round partly out.
        uint256 aliceShares = vault.balanceOf(alice);
        vm.prank(alice);
        uint256 id = vault.withdraw(aliceShares, 0, new uint32[](0));
        _nextBlocks(1);
        vm.prank(keeper);
        vault.processWithdrawal(id, new uint32[](0));
        (uint256 fraction, uint32 perpsWalked,) = vault.openRound();
        assertGt(fraction, 0, "a round is partly out");
        assertGt(perpsWalked, 0, "its first chunk went");
        assertLt(perpsWalked, vault.MAX_ACTIVE(), "more chunks to go");
        _nextBlocks(1);

        uint256 bobShares = vault.balanceOf(bob) / 2;
        (chain,) = _estimate(
            "withdrawal during a partly sent round",
            bob,
            abi.encodeCall(vault.withdraw, (bobShares, 0, new uint32[](0)))
        );
        (, uint32 perpsAfter, uint32 spotsAfter) = vault.openRound();
        assertGt(perpsAfter + spotsAfter, perpsWalked, "bob's call sent the next chunk");
    }
}
