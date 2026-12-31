// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {IOpenVault} from "../../src/interfaces/IOpenVault.sol";
import {TradingMode, VaultParams} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @notice Review 12, R12-2 (kept under swing pricing): an Agent-mode request whose share of the listed position is
///         under the 10 USD exchange minimum is never refused. Its claim is fixed at the request like any other; the
///         closing rounds grow a slice under the minimum to it when the queue is short, and the overdue stop applies
///         to it like any other. Only a list that holds no position while perps are open is refused (review 11 info
///         ii): the rounds could free nothing for it.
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

    function _hype() internal pure returns (uint32[] memory m) {
        m = new uint32[](1);
        m[0] = HYPE_PERP;
    }

    /// A 15 USD position in a 20,000 USDC vault: Bob's whole exit lists it and goes through; the free USDC pays him a
    /// block later; Alice's smaller request and the leader's go through too.
    function test_fixed_R12_2_dustSlices_requestAcceptedAndPaid() public {
        _openLong(vault, HYPE_PERP, HYPE_ORACLE_RAW, 26e8, 60_000_000); // 0.6 HYPE, 15 USD
        _nextBlocks(_creditBlocks() + 1);
        uint256 bobShares = vault.balanceOf(bob);
        vm.prank(bob);
        uint256 id = vault.withdraw(bobShares, 0, _hype());
        assertEq(vault.withdrawal(id).shares, bobShares, "queued in full");
        assertTrue(_processUntilPaid(vault, id, _hype(), 4), "paid");
        vm.prank(alice);
        uint256 id2 = vault.withdraw(1000e18, 0, _hype());
        assertTrue(_processUntilPaid(vault, id2, _hype(), 4), "paid");
    }

    /// A 100 USD remnant refuses nobody: a 1,000 USDC withdrawal (slice 4.75 USD) and a 2,200 one (slice over 10 USD)
    /// both go through and are paid.
    function test_fixed_R12_2_hundredDollarRemnant_smallWithdrawalsGoThrough() public {
        _openLong(vault, HYPE_PERP, HYPE_ORACLE_RAW, 26e8, 4e8); // 4 HYPE = 100 USD
        _nextBlocks(_creditBlocks() + 1);
        vm.prank(bob);
        uint256 id = vault.withdraw(1000e18, 0, _hype());
        assertTrue(_processUntilPaid(vault, id, _hype(), 4), "paid");
        vm.prank(bob);
        uint256 id2 = vault.withdraw(2200e18, 0, _hype());
        assertTrue(_processUntilPaid(vault, id2, _hype(), 4), "paid");
    }

    /// Still refused: a list that holds no position while perps are open (the review-11 rule).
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
        vault.withdraw(bobShares, 0, other);
        vm.prank(bob);
        vm.expectRevert(IOpenVault.NothingToClose.selector);
        vault.withdraw(bobShares, 0, new uint32[](0));
    }
}
