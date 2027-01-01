// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {VaultAccount} from "../../src/VaultAccount.sol";
import {VaultAccountFactory} from "../../src/VaultAccountFactory.sol";
import {IOpenVault} from "../../src/interfaces/IOpenVault.sol";
import {TradingMode, VaultParams} from "../../src/types/VaultTypes.sol";
import {VAULT_TRANSFER_BLOCKS} from "../mocks/LateCoreWriter.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @notice Review 10: finding 14 (VaultAccount keeps a stale `pendingTarget`), 15 (a one-block mark spike at the
///         daily checkpoint) and 21 (`quotePrices` before activation), each fixed.
contract MiscRegressionTest is VaultTestBase {
    address internal hlpA = makeAddr("hlpA");
    address internal hlpB = makeAddr("hlpB");

    /// Before the fix (R10-14): Alice's first deposit arrived with `pendingTarget` = A; she collected it before
    /// anyone called `investPending`, so the target stayed; months later she invested in B and withdrew from it, and
    /// while that money sat in her account's perp balance anyone's `investPending` sent it into A, locked for a day.
    /// Fixed: `collect` and `withdraw` clear the target.
    function test_fixed_finding14_collectClearsTheFirstTarget() public {
        VaultAccountFactory accounts =
            new VaultAccountFactory(address(new VaultAccount()), owner, address(feeRouter), 0);
        vm.deal(address(accounts), 1 ether);
        vm.prank(alice);
        usdc.approve(address(accounts), type(uint256).max);

        vm.prank(alice);
        VaultAccount account = VaultAccount(payable(accounts.deposit(hlpA, 1000e6)));
        _nextBlocks(2);
        assertEq(account.pendingTarget(), hlpA);
        vm.prank(alice);
        account.collect();
        _nextBlocks(2);
        account.claim();
        assertEq(account.pendingTarget(), address(0), "nothing pending once she took the money");

        vm.prank(alice);
        accounts.deposit(hlpB, 500e6);
        _nextBlocks(VAULT_TRANSFER_BLOCKS);
        vm.warp(block.timestamp + 2 days);
        vm.prank(alice);
        account.withdraw(hlpB, 0);
        _nextBlocks(VAULT_TRANSFER_BLOCKS);
        (,, uint64 onCore,) = account.position(hlpB);
        assertEq(onCore, 500e6, "back in her account, waiting for collect");
        vm.prank(keeper);
        vm.expectRevert(VaultAccount.NothingPending.selector);
        account.investPending();
        vm.prank(alice);
        account.collect();
        _nextBlocks(2);
        assertEq(account.claim(), 500e6, "hers");
    }

    /// Before the fix (R10-15): at the daily checkpoint `_syncAt` took the live (mark) price of whatever call came
    /// first. A 30% mark spike for one block on the whole-NAV position, with anyone's `checkpoint()` in that block,
    /// set a checkpoint 30% above the normal price; the normal price then read as a 23% drawdown, and ten minutes of
    /// sightings stopped the vault. Fixed: the checkpoint is taken at the exit side of the one asset function (a long
    /// at the lower of mark and oracle), the sighting reads the entry side (the higher), so a one-sided push moves
    /// neither against the vault.
    function test_fixed_finding15_oneBlockMarkSpikeAtTheCheckpoint_noDrawdown() public {
        VaultParams memory p = _params(TradingMode.Strict);
        p.performanceFeeBps = 0;
        p.maxDrawdownBps = 2000;
        OpenVault vault = _createVault(p);
        _deposit(vault, alice, 10_000e6);
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
        // The whole NAV in one long at 1x (the simulator books unrealised PnL in full only at 1x).
        CoreSimulatorLib.forcePerpLeverage(address(vault), HYPE_PERP, 1);
        for (uint256 i = 0; i < 4; i++) {
            vm.prank(leader);
            vault.placeOrder(HYPE_PERP, true, 25e8, 100e8, false, 3, 0);
            _nextBlocks(1);
        }
        _nextBlocks(_creditBlocks() + 1);
        uint256 normal = vault.sharePrice();
        vm.warp(block.timestamp + 1 days);
        _nextBlocks(1);
        // The spike block.
        CoreSimulatorLib.setMarkPx(HYPE_PERP, 325_000);
        vm.prank(keeper);
        vault.checkpoint();
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
        _nextBlocks(1);
        uint256 checkpoint = vault.checkpointPrice();
        emit log_named_uint("normal price     ", normal);
        emit log_named_uint("checkpoint taken ", checkpoint);
        assertApproxEqRel(checkpoint, normal, 0.005e18, "the checkpoint is the oracle-side price, not the spike's");
        assertApproxEqRel(vault.sharePrice(), normal, 0.01e18, "the price is back to normal");
        vm.prank(keeper);
        vm.expectRevert(IOpenVault.EmergencyConditionNotMet.selector);
        vault.triggerEmergency(0, new uint32[](0), new uint32[](0), new uint64[](0));
        assertFalse(vault.emergency(), "no drawdown at a normal price");

        // The other direction: a mark pushed down for a block does not start a sighting either (the entry side).
        CoreSimulatorLib.setMarkPx(HYPE_PERP, 175_000);
        vm.prank(keeper);
        vm.expectRevert(IOpenVault.EmergencyConditionNotMet.selector);
        vault.triggerEmergency(0, new uint32[](0), new uint32[](0), new uint64[](0));
    }

    /// Before the fix (R10-21): before activation `quotePrices` divided the NAV, already short of HyperCore's 1 USDC
    /// account fee, by the seed's shares: 0.99 for a 100 USDC seed, while the first deposit activates the vault,
    /// which cuts the leader's shares so the price is 1.00; a deposit sent with the quote as `maxPrice` reverted
    /// `Slippage`. Fixed: before activation both quotes are the price activation sets, as `sharePrice`.
    function test_fixed_finding21_quoteBeforeActivation_firstDepositAtTheQuoteGoesThrough() public {
        // Agent mode: a strict vault is a draft that only its leader's `start` activates (DraftVault.t.sol).
        VaultParams memory p = _params(TradingMode.Agent);
        vm.prank(leader);
        OpenVault vault = OpenVault(payable(factory.createVault{value: CREATION_FEE}(p, 100e6)));
        _nextBlocks(2);
        assertFalse(vault.activated());
        (uint256 depositQuote, uint256 withdrawalQuote) = vault.quotePrices();
        assertEq(depositQuote, 1e18, "the price activation sets");
        assertEq(withdrawalQuote, 1e18);
        assertEq(vault.sharePrice(), 1e18);
        _approveVault(vault, alice);
        vm.prank(alice);
        uint256 shares = vault.deposit(1000e6, depositQuote);
        assertEq(shares, 1000e18, "at 1.00 a share");
        assertTrue(vault.activated());
    }
}
