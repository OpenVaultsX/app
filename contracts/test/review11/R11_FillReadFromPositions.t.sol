// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {TradingMode, VaultParams, Withdrawal} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @notice Review 11, R11-5: what filled of a withdrawal's closes is read from the position's size change since the
///         send (`CoreOrders.filled`, knowledge W5), so any other trade on that market inside the window is booked
///         as the leaver's fill. A leader (strict mode, a reduce-only IOC within the band) or an Agent-mode key can
///         (a) make a close that did NOT fill read as filled by selling the slice at the market: the leaver is paid
///         the pre-move price while the vault sold after the move; or (b) make a close that DID fill read as unfilled
///         by buying the slice back: the leaver's shares come back uncharged while the vault paid the round trip.
///         Setup as R10_ModelA: leader 1,000 + Bob 1,000 + Mallory 18,000, long 2,240 HYPE at 25 at 20x.
contract R11_FillReadFromPositionsTest is VaultTestBase {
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
        assertEq(_szi(), 224_000, "2,240 HYPE long");
    }

    function _szi() internal view returns (int64) {
        return PrecompileLib.position(address(vault), HYPE_PERP).szi;
    }

    function _value(address who) internal view returns (uint256) {
        int256 nav = vault.netAssets();
        return nav <= 0 ? 0 : vault.balanceOf(who) * uint256(nav) / vault.totalSupply();
    }

    function _setPx(uint64 raw) internal {
        _mockOraclePx(HYPE_PERP, raw);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, raw);
    }

    /// (a) Mallory (the leader's alt, or anyone the leader favours) asks out at the narrowest band (10 bps) at 25.
    ///     The market falls 3% before her close lands: it does not fill. The leader sells her slice at 24.25 with a
    ///     reduce-only IOC inside the window; the resolution reads the position down by her part and pays her the
    ///     price of 25 (less 25 bps). Without the leader's sell she is cancelled and holds the loss like everyone.
    function test_R11_5a_leaderSellInTheWindow_unfilledCloseReadsFilled_leaverPaidThePreCrashPrice() public {
        uint256 bobBefore = _value(bob);
        uint256 shares = vault.balanceOf(mallory);
        vm.prank(mallory);
        uint256 id = vault.withdraw(shares, 0, 10, new uint32[](0));
        Withdrawal memory w = vault.withdrawal(id);
        uint256 owed = w.assets;
        // The honest path, for comparison.
        uint256 snap = vm.snapshotState();
        _setPx(242_500); // 24.25: her sell at 24.975 does not fill
        _nextBlocks(1);
        assertEq(_szi(), 224_000, "nothing filled");
        _nextBlocks(_creditBlocks() + 1);
        vm.prank(keeper);
        vault.processWithdrawal(id);
        assertTrue(vault.withdrawal(id).resolved && vault.withdrawal(id).assets == 0, "cancelled");
        assertEq(vault.balanceOf(mallory), shares, "shares back");
        uint256 bobHonest = _value(bob);
        vm.revertToState(snap);

        // The attack: the same crash; the leader sells her slice (2,016 HYPE) inside the band of the new oracle.
        _setPx(242_500);
        _nextBlocks(1);
        assertEq(_szi(), 224_000, "her close did not fill");
        uint64 part = uint64(uint256(224_000) * w.closeNum / w.closeDen);
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, false, 2401e6, uint64(part) * 1e6, true, 3, 0); // 24.01, 1% under 24.25
        _nextBlocks(1);
        assertEq(uint64(_szi()), 224_000 - part, "the leader's sell reduced the position by her part");
        _nextBlocks(_creditBlocks() + 1);
        vm.prank(keeper);
        vault.processWithdrawal(id);
        w = vault.withdrawal(id);
        assertTrue(w.resolved, "resolved");
        assertEq(w.assets, owed, "read as filled in full: she is owed the whole pre-crash amount");
        assertEq(vault.balanceOf(mallory), 0, "no shares back");
        uint256 bobAttacked = _value(bob);
        emit log_named_uint("Mallory owed at 25 (6 dec)", owed);
        emit log_named_uint("Bob before", bobBefore);
        emit log_named_uint("Bob, honest path (she is cancelled, shares the 3% loss)", bobHonest);
        emit log_named_uint("Bob, attacked (she is paid at 25, the sell went at 24.25)", bobAttacked);
        assertLt(bobAttacked, bobHonest * 3 / 4, "Bob pays her the crash");
    }

    /// (b) The other way: Bob's close fills (the market held), the leader buys the slice back inside the window (a
    ///     sized order within the caps); the resolution reads the position unchanged and cancels his request: shares
    ///     back, no charge, while the vault sold and re-bought 2,800 USD (fees and spread on the stayers). Repeatable
    ///     every window; an Agent-mode key does it with no cap at all.
    function test_R11_5b_leaderBuyBackInTheWindow_filledCloseReadsUnfilled_leaverUnchargedVaultPaidTheRoundTrip()
        public
    {
        uint256 shares = vault.balanceOf(bob);
        vm.prank(bob);
        uint256 id = vault.withdraw(shares, 0, 200, new uint32[](0));
        uint256 charge = vault.withdrawal(id).shares * vault.withdrawal(id).price / 1e30 - vault.withdrawal(id).assets;
        _nextBlocks(1);
        uint64 part = 224_000 - uint64(_szi());
        assertGt(part, 0, "his close filled");
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, true, PX, uint64(part) * 1e6, false, 3, 0);
        _nextBlocks(1);
        assertEq(_szi(), 224_000, "bought back");
        _nextBlocks(_creditBlocks() + 1);
        vm.prank(keeper);
        vault.processWithdrawal(id);
        assertTrue(vault.withdrawal(id).resolved);
        assertEq(vault.withdrawal(id).assets, 0, "read as unfilled: cancelled");
        assertEq(vault.balanceOf(bob), shares, "all his shares back, nothing charged");
        emit log_named_uint("charge he would have paid (6 dec)", charge);
        emit log_named_uint("notional the vault sold and bought back (6 dec)", uint256(part) * HYPE_ORACLE_RAW);
    }
}
