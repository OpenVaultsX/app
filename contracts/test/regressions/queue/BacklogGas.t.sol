// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {OpenVault} from "../../../src/OpenVault.sol";
import {TradingMode} from "../../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../../utils/VaultTestBase.sol";

/// @notice Independent review (L-1): what paying a backlog of withdrawals adds to the call that pays it. `withdraw`
///         and `processWithdrawal` paid up to MAX_PER_CALL (30) queued withdrawals before their own work, on top of a
///         walk over up to 30 held assets; the M9 budget (2.5M of a 3M small block) was measured without a backlog.
///         Fixed: a withdrawal (like a deposit) pays at most 5 queued ones, `processWithdrawal` and `distribute` at
///         most MAX_PER_CALL = 10. Here the vault holds nothing on HyperCore beyond USDC, so the gas difference is the
///         payment loop alone (EVM gas with the repo's MockUSDC; Circle's proxied USDC costs more per transfer).
contract BacklogGasRegressionTest is VaultTestBase {
    address[] internal holders;

    /// @dev Thirty holders of 100 USDC each withdraw everything in one block: HyperEVM holds no USDC, so all wait.
    function _backlog() internal returns (OpenVault vault) {
        vault = _createVault(TradingMode.Strict);
        for (uint256 i = 0; i < 31; i++) {
            holders.push(address(uint160(0xA000 + i)));
            _fund(holders[i], 100e6);
            _approveVault(vault, holders[i]);
            vm.prank(holders[i]);
            vault.deposit(100e6, type(uint256).max);
        }
        _nextBlocks(_creditBlocks() + 2);
        // One send to HyperCore per credit window: the leader deploys what the other deposits left on HyperEVM.
        vm.prank(leader);
        vault.deployToCore();
        _nextBlocks(_creditBlocks() + 2);
        for (uint256 i = 0; i < 30; i++) {
            uint256 shares = vault.balanceOf(holders[i]);
            vm.prank(holders[i]);
            vault.withdraw(shares, 0, new uint32[](0));
        }
        assertEq(vault.payHead(), 0, "none paid yet");
        // Their USDC lands on HyperEVM (asked for by the first request and the next one, a block apart).
        _nextBlocks(2);
        vm.prank(keeper);
        vault.processWithdrawal(0, new uint32[](0));
        _nextBlocks(2);
    }

    /// @notice Regression for L-1: with the USDC for all 30 on HyperEVM, `processWithdrawal` pays 10 per call, and a
    ///         new withdrawal pays at most 3 queued ones before its own work (5 until review 2).
    function test_fixed_paymentsPerCallCapped() public {
        OpenVault vault = _backlog();
        uint256 head = vault.payHead();
        assertLt(head, 10, "most still queued");
        assertEq(vault.MAX_PER_CALL(), 10);

        uint256 g = gasleft();
        vm.prank(keeper);
        vault.processWithdrawal(29, new uint32[](0));
        uint256 used = g - gasleft();
        assertEq(vault.payHead(), head + 10, "ten more");
        emit log_named_uint("processWithdrawal paying 10, gas (simulator, no positions)", used);

        // The 31st holder's withdrawal pays at most 3 of the 10 still queued (5 until review 2, whose gas scenario with
        // 8 perp dexes needed the room), then its own (which is not reached).
        uint256 shares = vault.balanceOf(holders[30]);
        vm.prank(holders[30]);
        g = gasleft();
        vault.withdraw(shares, 0, new uint32[](0));
        used = g - gasleft();
        assertEq(vault.payHead(), head + 13, "a withdrawal pays at most 3 queued ones");
        emit log_named_uint("withdraw paying 3, gas (simulator, no positions)", used);
        // Ten payments cost about what thirty did before divided by three: bounded per call, whatever the backlog.
        assertLt(used, 1_500_000);
    }
}
