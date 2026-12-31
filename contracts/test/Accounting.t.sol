// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {OpenVault} from "../src/OpenVault.sol";
import {TradingMode} from "../src/types/VaultTypes.sol";
import {VaultTestBase} from "./utils/VaultTestBase.sol";

contract AccountingTest is VaultTestBase {
    OpenVault internal vault;

    function setUp() public override {
        super.setUp();
        vault = _createVault(TradingMode.Agent);
    }

    /// @notice Two depositors enter, the Core account moves by a random PnL, both exit. Each is owed their
    ///         pro-rata share of NAV at request time (up to rounding), every withdrawal is eventually paid in full,
    ///         and the vault is never short afterwards.
    function testFuzz_depositPnlWithdraw_conservesValue(uint96 aliceIn, uint96 bobIn, uint64 coreAfter) public {
        uint256 aliceShares = _deposit(vault, alice, bound(aliceIn, 10e6, 50_000e6));
        uint256 bobShares = _deposit(vault, bob, bound(bobIn, 10e6, 50_000e6));

        // Everything is on the Core perp account; it moves by a random PnL from -99% to +100%.
        uint256 coreBefore = uint256(vault.netAssets());
        _setPerpBalance(vault, uint64(bound(coreAfter, coreBefore / 100, coreBefore * 2)));
        if (vault.netAssets() <= 0) return;

        uint256 aliceId = _withdraw(vault, alice, aliceShares);
        _nextBlocks(2);
        uint256 priceAfterAlice = vault.sharePrice();
        uint256 bobId = _withdraw(vault, bob, bobShares);
        assertApproxEqRel(vault.sharePrice(), priceAfterAlice, 1e12, "an exit does not move the price for others");

        uint256 aliceOwed = _owed(vault, aliceId);
        uint256 bobOwed = _owed(vault, bobId);
        assertEq(vault.totalOwed() + _paidAmount(aliceId, aliceOwed) + _paidAmount(bobId, bobOwed), aliceOwed + bobOwed);

        // Keepers bring USDC back until both are paid.
        for (uint256 round = 0; round < 4 && vault.totalOwed() > 0; round++) {
            _process(aliceId);
            _process(bobId);
            _nextBlocks(2);
            vm.warp(block.timestamp + vault.FUNDS_REQUEST_DELAY());
        }
        assertEq(vault.totalOwed(), 0, "everyone paid");
        assertGe(vault.netAssets(), 0, "remaining holders are not short");
    }

    function _paidAmount(uint256 id, uint256 owed) internal view returns (uint256) {
        return _paid(vault, id) ? owed : 0;
    }

    function _process(uint256 id) internal {
        if (_paid(vault, id)) return;
        vm.prank(keeper);
        try vault.processWithdrawal(id, new uint32[](0)) {} catch {}
    }
}
