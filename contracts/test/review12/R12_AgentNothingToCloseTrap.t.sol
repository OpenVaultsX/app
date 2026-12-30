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

    /// FIXED (review 12): a request whose share of every listed position is under the 10 USD minimum sends nothing,
    /// resolves in full at once with `tried` set (the slices stay with the holders who remain, charged as if
    /// closed) and is paid; the overdue stop applies to it like any other.
    function test_fixed_R12_2_dustSlices_requestResolvesAtOnceAndIsPaid() public {
        _openLong(vault, HYPE_PERP, HYPE_ORACLE_RAW, 26e8, 60_000_000); // 0.6 HYPE, 15 USD
        _nextBlocks(_creditBlocks() + 1);
        uint256 bobShares = vault.balanceOf(bob);
        vm.prank(bob);
        uint256 id = vault.withdraw(bobShares, 0, 200, _hype());
        assertTrue(vault.withdrawal(id).tried, "tried");
        assertTrue(vault.withdrawal(id).resolved, "resolved at once");
        assertGt(vault.withdrawal(id).assets, 0, "owed in full");
        _nextBlocks(2);
        vm.prank(keeper);
        vault.processWithdrawal(id);
        assertTrue(vault.withdrawal(id).paid, "paid");
        // A smaller request, the widest band, the leader: all go through.
        vm.prank(alice);
        uint256 id2 = vault.withdraw(1000e18, 0, 500, _hype());
        assertTrue(vault.withdrawal(id2).tried && vault.withdrawal(id2).resolved);
    }

    /// FIXED: a 100 USD remnant refuses nobody: a 1,000 USDC withdrawal (slice 4.75 USD) resolves at once and is
    /// paid; a 2,200 one (slice over 10 USD) sends its close.
    function test_fixed_R12_2_hundredDollarRemnant_smallWithdrawalsGoThrough() public {
        _openLong(vault, HYPE_PERP, HYPE_ORACLE_RAW, 26e8, 4e8); // 4 HYPE = 100 USD
        _nextBlocks(_creditBlocks() + 1);
        vm.prank(bob);
        uint256 id = vault.withdraw(1000e18, 0, 200, _hype());
        assertTrue(vault.withdrawal(id).tried && vault.withdrawal(id).resolved, "dust slice: resolved at once");
        _nextBlocks(2);
        vm.prank(keeper);
        vault.processWithdrawal(id);
        assertTrue(vault.withdrawal(id).paid);
        vm.prank(bob);
        uint256 id2 = vault.withdraw(2200e18, 0, 200, _hype());
        assertTrue(vault.withdrawal(id2).tried);
        assertFalse(vault.withdrawal(id2).resolved, "its close is out");
    }

    /// Still refused: a list that holds no position while perps are open (the review-11 rule, narrowed).
    function test_fixed_R12_2_listHoldingNoPosition_refused() public {
        hyperCore.registerPerpAssetInfo(
            HYPE_PERP + 1,
            PrecompileLib.PerpAssetInfo({
                coin: "OTHER", marginTableId: 52, szDecimals: 2, maxLeverage: 10, onlyIsolated: false
            })
        );
        _openLong(vault, HYPE_PERP, HYPE_ORACLE_RAW, 26e8, 40e8);
        _nextBlocks(_creditBlocks() + 1);
        uint32[] memory other = new uint32[](1);
        other[0] = HYPE_PERP + 1;
        uint256 bobShares = vault.balanceOf(bob);
        vm.prank(bob);
        vm.expectRevert(IOpenVault.NothingToClose.selector);
        vault.withdraw(bobShares, 0, 200, other);
        vm.prank(bob);
        vm.expectRevert(IOpenVault.NothingToClose.selector);
        vault.withdraw(bobShares, 0, 200, new uint32[](0));
    }
}
