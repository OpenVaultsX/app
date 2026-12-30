// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {IOpenVault} from "../../src/interfaces/IOpenVault.sol";
import {TradingMode, VaultParams} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @notice Review 12, R12-2: the review-11 info (ii) fix refuses an Agent-mode request whose round "closes nothing"
///         (`_payOrClose`: `NothingToClose` unless `w.tried`), and `tried` is set only when an order went out or no
///         perp position exists. An Agent vault sizes `sendable` on the whole perp notional (`VaultMath.closeNotional`,
///         not per position), so `closes` is true, but `CoreOrders._closePerp` drops a slice under the 10 USD
///         exchange minimum: a request whose share of every listed position is under 10 USD sends nothing, and the
///         request reverts. With one 15 USD position open, nobody holding under two thirds of the vault can withdraw
///         anything, listing markets or not; the overdue stop needs a resolved withdrawal, so it is out of reach too.
///         Before the patch such a request resolved in full at once and was paid.
contract R12_AgentNothingToCloseTrapTest is VaultTestBase {
    OpenVault internal vault;

    function setUp() public override {
        super.setUp();
        VaultParams memory p = _params(TradingMode.Agent);
        p.performanceFeeBps = 0;
        vault = _createVault(p);
        _deposit(vault, bob, 10_000e6);
        _deposit(vault, alice, 10_000e6);
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
    }

    function _hype() internal returns (uint32[] memory m) {
        m = new uint32[](1);
        m[0] = HYPE_PERP;
    }

    /// The key opens 0.6 HYPE (15 USD) in a 21,000 USDC vault: every holder is locked in.
    function test_R12_2_fifteenDollarPositionLocksEveryHolderIn() public {
        _openLong(vault, HYPE_PERP, HYPE_ORACLE_RAW, 26e8, 60_000_000); // 0.6 HYPE
        _nextBlocks(_creditBlocks() + 1);
        assertEq(PrecompileLib.position(address(vault), HYPE_PERP).szi, 60, "0.6 HYPE, 15 USD");

        // Bob (47.6% of the vault) cannot take everything out: his share of the position is 0.28 HYPE = 7 USD.
        uint256 bobShares = vault.balanceOf(bob);
        vm.prank(bob);
        vm.expectRevert(IOpenVault.NothingToClose.selector);
        vault.withdraw(bobShares, 0, 200, _hype());
        // Nor part of it, nor with the widest band, nor listing nothing.
        vm.prank(bob);
        vm.expectRevert(IOpenVault.NothingToClose.selector);
        vault.withdraw(1000e18, 0, 500, _hype());
        vm.prank(bob);
        vm.expectRevert(IOpenVault.NothingToClose.selector);
        vault.withdraw(bobShares, 0, 200, new uint32[](0));
        // Alice the same; the leader too.
        uint256 aliceShares = vault.balanceOf(alice);
        uint256 leaderShares = vault.balanceOf(leader);
        vm.prank(alice);
        vm.expectRevert(IOpenVault.NothingToClose.selector);
        vault.withdraw(aliceShares, 0, 200, _hype());
        vm.prank(leader);
        vm.expectRevert(IOpenVault.NothingToClose.selector);
        vault.withdraw(leaderShares, 0, 200, _hype());

        // No stop is reachable: nothing is overdue (no withdrawal exists) and there is no drawdown.
        vm.warp(block.timestamp + 2 days);
        vm.prank(keeper);
        vm.expectRevert(IOpenVault.EmergencyConditionNotMet.selector);
        vault.triggerEmergency(0, new uint32[](0), new uint32[](0), new uint64[](0));
        assertFalse(vault.emergency());
        emit log_named_uint("perp notional that locks 21,000 USDC in (USD, 6 dec)", 15e6);
    }

    /// Not only malice: a 100 USD remnant of a position refuses every withdrawal under about 10% of the vault.
    function test_R12_2_hundredDollarRemnant_refusesWithdrawalsUnderTenPercentOfTheVault() public {
        _openLong(vault, HYPE_PERP, HYPE_ORACLE_RAW, 26e8, 4e8); // 4 HYPE = 100 USD
        _nextBlocks(_creditBlocks() + 1);
        // Bob wants 1,000 USDC of his 10,000: his slice is 0.19 HYPE (4.75 USD).
        vm.prank(bob);
        vm.expectRevert(IOpenVault.NothingToClose.selector);
        vault.withdraw(1000e18, 0, 200, _hype());
        vm.prank(bob);
        vm.expectRevert(IOpenVault.NothingToClose.selector);
        vault.withdraw(2000e18, 0, 200, _hype());
        // 2,200 USDC (10.5% of the vault) is the smallest he can take: 0.41 HYPE = 10.25 USD.
        vm.prank(bob);
        uint256 id = vault.withdraw(2200e18, 0, 200, _hype());
        assertTrue(vault.withdrawal(id).tried);
        // The platform's own fee shares (small by construction) could never be redeemed either.
    }
}
