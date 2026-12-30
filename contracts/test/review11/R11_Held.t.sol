// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {PlatformTunables, TradingMode, VaultParams, Withdrawal} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @notice Review 11: the attacks that held under Model A, kept as passing tests (each passes when the attack fails).
///         Setup as R10_ModelA: leader 1,000 + Bob 1,000 + Mallory 18,000, long 2,240 HYPE at 25 at 20x, strict.
///         The simulator fills an IOC at the mark of the landing block; "the leaver fills their own close at the
///         worst price" is the mark set at the band's edge for that block (the counterparty's gain is the vault's
///         slippage).
contract R11_HeldTest is VaultTestBase {
    uint64 internal constant PX = 25e8;
    address internal mallory = makeAddr("mallory");
    OpenVault internal vault;

    function setUp() public override {
        super.setUp();
        VaultParams memory p = _params(TradingMode.Strict);
        p.performanceFeeBps = 0;
        vault = _createVault(p);
        _deposit(vault, bob, 1000e6);
        _fund(mallory, 100_000e6);
        _approveVault(vault, mallory);
        _deposit(vault, mallory, 18_000e6);
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.forcePerpLeverage(address(vault), HYPE_PERP, 20);
        for (uint256 i = 0; i < 7; i++) {
            vm.prank(leader);
            vault.placeOrder(HYPE_PERP, true, PX, 320e8, false, 3, 0);
            _nextBlocks(1);
        }
        _nextBlocks(_creditBlocks() + 1);
    }

    function _value(address who) internal view returns (uint256) {
        int256 nav = vault.netAssets();
        return nav <= 0 ? 0 : vault.balanceOf(who) * uint256(nav) / vault.totalSupply();
    }

    function _landAt(uint64 raw) internal {
        CoreSimulatorLib.setMarkPx(HYPE_PERP, raw);
        _nextBlocks(1);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
    }

    /// Attack 1: the leaver's other account is the only bid, at the edge of the widest band (5%). The vault's
    /// slippage (5% of her notional) goes to her other pocket, but her charge was 5.15% of the same notional: the
    /// stayers end ahead by the taker and close fees; she is behind by them (plus HyperCore's fees on the other side).
    function test_held_attack1_leaverAsCounterpartyAtTheBandsEdge_stayersNeverPay() public {
        uint256 bobBefore = _value(bob);
        uint256 shares = vault.balanceOf(mallory);
        uint256 worth = shares * vault.sharePrice() / 1e30;
        vm.prank(mallory);
        uint256 id = vault.withdraw(shares, 0, 500, new uint32[](0));
        Withdrawal memory w = vault.withdrawal(id);
        uint256 notional = uint256(224_000) * w.closeNum / w.closeDen * HYPE_ORACLE_RAW;
        // Her close fills 5% under the mark: the other pocket buys 2,016 HYPE at 23.75.
        _landAt(HYPE_ORACLE_RAW * 95 / 100);
        _nextBlocks(_creditBlocks() + 1);
        vm.prank(keeper);
        vault.processWithdrawal(id); // resolves, asks HyperCore for the rest
        _nextBlocks(2);
        vm.prank(keeper);
        vault.processWithdrawal(id); // pays
        assertTrue(vault.withdrawal(id).paid, "paid");
        uint256 pocket = notional * 500 / 10_000; // what the other account gained (the vault's slippage)
        uint256 paid = vault.withdrawal(id).assets;
        emit log_named_uint("her shares were worth", worth);
        emit log_named_uint("paid to her", paid);
        emit log_named_uint("gained in the other pocket", pocket);
        emit log_named_uint("Bob before / after", bobBefore);
        emit log_named_uint("Bob after", _value(bob));
        assertLt(paid + pocket, worth, "she ends behind by the taker and close fees");
        assertGe(_value(bob) + 2, bobBefore, "Bob is whole");
    }

    /// Attack 4: a leaver whose slice is under 10 USD is charged on it and nothing is sent; paid at once; the stayers
    /// keep the position and the charge.
    function test_held_attack4_dustSliceChargedNotSent_stayersWhole() public {
        // The platform's minimum at its lowest bound (1 USDC), so a 2 USDC holder exists: their share of the 56,000
        // USD position is 5.6 USD, under the exchange minimum.
        PlatformTunables memory t = factory.tunables();
        t.minWithdrawal = 1e6;
        vm.prank(owner);
        factory.setTunables(t);
        address dusty = makeAddr("dusty");
        _fund(dusty, 100e6);
        _approveVault(vault, dusty);
        _deposit(vault, dusty, 2e6);
        uint256 bobBefore = _value(bob);
        uint256 shares = vault.balanceOf(dusty);
        vm.prank(dusty);
        uint256 id = vault.withdraw(shares, 0, 10, new uint32[](0));
        Withdrawal memory w = vault.withdrawal(id);
        assertTrue(w.resolved && w.paid, "resolved and paid in the call: nothing to wait for");
        assertEq(w.closeDen, 0, "no round");
        assertGt(w.shares * w.price / 1e30, w.assets, "charged on the slice it did not close");
        assertEq(PrecompileLib.position(address(vault), HYPE_PERP).szi, 224_000, "nothing closed");
        assertGe(_value(bob) + 1, bobBefore, "Bob whole");
    }

    /// Attack 2: a churner in and out around a quiet market loses the charge; the stayers' value never falls.
    function test_held_attack2_churnRoundTrip_costsTheChurner_stayersNeverFall() public {
        address churner = makeAddr("churner");
        _fund(churner, 100_000e6);
        _approveVault(vault, churner);
        uint256 bobBefore = _value(bob);
        uint256 before = usdc.balanceOf(churner);
        for (uint256 i = 0; i < 3; i++) {
            _deposit(vault, churner, 5000e6);
            uint256 shares = vault.balanceOf(churner);
            vm.prank(churner);
            uint256 id = vault.withdraw(shares, 0, 10, new uint32[](0));
            _nextBlocks(1);
            _nextBlocks(_creditBlocks() + 1);
            vm.prank(keeper);
            vault.processWithdrawal(id);
            assertTrue(vault.withdrawal(id).paid);
            assertGe(_value(bob) + 2, bobBefore, "Bob never falls");
        }
        emit log_named_uint("churner lost (6 dec)", before - usdc.balanceOf(churner));
        assertLt(usdc.balanceOf(churner), before, "the churner pays");
    }

    /// Attack 6: `processWithdrawal(id)` with an id already paid resolves and pays nothing (the walk goes up to
    /// `id`), but still sends a waiting round and asks for the queue's USDC: an observation, no harm (anyone calls
    /// with a later id; the site passes the user's own).
    function test_held_attack6_processWithdrawalWithAnOldId_paysNothingButIsHarmless() public {
        uint256 shares = vault.balanceOf(bob);
        vm.prank(bob);
        uint256 id = vault.withdraw(shares, 0, 200, new uint32[](0));
        _nextBlocks(_creditBlocks() + 2);
        vm.prank(keeper);
        vault.processWithdrawal(id);
        assertTrue(vault.withdrawal(id).paid);
        uint256 m = vault.balanceOf(mallory) / 10;
        vm.prank(mallory);
        uint256 id2 = vault.withdraw(m, 0, 200, new uint32[](0));
        _nextBlocks(_creditBlocks() + 2);
        vm.prank(keeper);
        vault.processWithdrawal(id); // the old id: walks up to `id` only, so it neither resolves nor pays id2
        assertFalse(vault.withdrawal(id2).resolved, "not resolved by a call for an earlier id");
        assertFalse(vault.withdrawal(id2).paid, "not paid by it either");
        vm.prank(keeper);
        vault.processWithdrawal(id2);
        assertTrue(vault.withdrawal(id2).paid);
    }
}
