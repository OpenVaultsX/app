// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {IOpenVault} from "../../src/interfaces/IOpenVault.sol";
import {TradingMode, VaultParams, Withdrawal} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @title H-8 regression: no deposit is taken while the share price has too few digits
/// @notice Audit finding H-8 (commit 066aded): the share price is NAV x 1e30 / supply, an integer with no lower bound.
///         A leader alone in the vault could lose their own money and redeposit until the price was 2 wei; a deposit
///         then lost half to the next one-unit fall of the price (one part in P at P wei). Two such rounds took the
///         supply past 2^128, and a waiting withdrawal stored its close fraction cut to 128 bits.
///
///         Fix: deposits revert `VaultInsolvent` while the share price is below MIN_DEPOSIT_PRICE = 1e12 (1e-6 USDC
///         per share); the stored close fraction goes through SafeCast; deposit shares are
///         `(net - entryFee) * supply / (nav + totalHeld + entryFee)`; the final price (and its 1-wei floor) is gone
///         with the distribution rounds.
///
///         The auditor's preparation now stops at its second loss: the leader's own redeposit is refused. From the
///         lowest price a deposit is still taken at, Alice's 20,000 loses only her share of the 0.60 USD of fills,
///         whether she withdraws or the vault is stopped.
///
/// @dev    The leader's losses are set on the simulator's perp balance (`_setPerpBalance`), as in the audit.
contract H8SharePricePrecisionTest is VaultTestBase {
    uint256 internal constant BPS = 10_000;
    uint256 internal constant SCALE = 1e30;
    /// @dev OpenVaultQueue.MIN_DEPOSIT_PRICE (internal there).
    uint256 internal constant MIN_DEPOSIT_PRICE = 1e12;
    uint64 internal constant PX = 25e8;
    uint256 internal constant PUT = 20_000e6;
    uint256 internal constant NET = PUT - PUT * 5 / BPS;

    OpenVault internal vault;

    function setUp() public override {
        super.setUp();
        deal(address(usdc), leader, 1_000_000e6);
        deal(address(usdc), alice, 1_000_000e6);
        vm.prank(owner);
        factory.setPlatformEntryFee(5);
        vault = _siteVault();

        // The audit's first round: the leader loses the seed down to 0.25 USD (price 2.5e14, still above the
        // minimum) and deposits 1,000 USDC again.
        _setPerpBalance(vault, 250_000);
        assertGe(vault.sharePrice(), MIN_DEPOSIT_PRICE);
        _deposit(vault, leader, 1000e6);
        // The second loss, down to 0.25 USD again.
        _setPerpBalance(vault, 250_000);
    }

    // ------------------------------------------------------------------ helpers

    /// @dev Strict, no entry or close fee, no lock-up, band 1%, order cap 50%, drawdown stop off (100%).
    function _siteVault() internal returns (OpenVault created) {
        VaultParams memory p = _params(TradingMode.Strict);
        p.performanceFeeBps = 2000;
        p.entryFeeBps = 0;
        p.closeFeeBps = 0;
        p.closeSlippageBps = 100;
        p.minLeaderShareBps = 0;
        p.maxDrawdownBps = 10_000;
        p.priceBandBps = 100;
        p.maxOrderNotionalBps = 5000;
        p.lockupSeconds = 0;
        p.liquidityBufferBps = 0;
        created = _createVault(p);
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.forcePerpLeverage(address(created), HYPE_PERP, 5);
    }

    /// @dev Smallest perp balance (6 decimals) at which `target` has a share price of at least `price`.
    function _navFor(OpenVault target, uint256 price) internal view returns (uint64) {
        return uint64(Math.mulDiv(price, target.totalSupply(), SCALE, Math.Rounding.Ceil));
    }

    function _val(address holder) internal view returns (uint256) {
        return Math.mulDiv(vault.balanceOf(holder), vault.sharePrice(), SCALE);
    }

    /// @dev `who` withdraws all shares and anyone processes the withdrawal until paid. Returns the USDC received.
    function _exitAll(address who) internal returns (uint256 got) {
        uint256 before = usdc.balanceOf(who);
        uint256 all = vault.balanceOf(who);
        vm.prank(who);
        uint256 id = vault.withdraw(all, 0, new uint32[](0));
        assertTrue(_processUntilPaid(vault, id, new uint32[](0), 8), "paid");
        got = usdc.balanceOf(who) - before;
    }

    /// @dev Alice deposits 20,000 USDC, then the leader opens and closes one 2,000 USD HYPE position inside the band
    ///      and the size cap. The fills cost the vault 1.5 bps each, 0.60 USD in all.
    function _depositThenOneRoundTrip() internal {
        uint256 seen = vault.sharePrice();
        vm.prank(alice);
        vault.deposit(PUT, seen * 101 / 100);
        _nextBlocks(vault.CORE_CREDIT_BLOCKS() + 1);
        assertApproxEqAbs(_val(alice), NET, 1, "her shares are worth the 19,990 she put in after the platform fee");

        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, true, PX, 80e8, false, 3, 0);
        _nextBlocks(2);
        assertEq(PrecompileLib.position(address(vault), HYPE_PERP).szi, 80e2, "filled");
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, false, PX, 80e8, true, 3, 0);
        _nextBlocks(vault.CORE_CREDIT_BLOCKS() + 1);
        assertEq(PrecompileLib.position(address(vault), HYPE_PERP).szi, 0, "closed again");
    }

    // ------------------------------------------------------------------ tests

    /// @notice The audit's preparation (five losses, four redeposits) stops at the second redeposit: after the second
    ///         loss to 0.25 USD the price is 6.26e10, under 1e12, and the leader's own deposit is refused. So is
    ///         Alice's.
    function test_fixed_leaderCannotRedepositIntoNearWipeOut() public {
        uint256 price = vault.sharePrice();
        emit log_named_uint("price after the second loss (wei)", price);
        assertLt(price, MIN_DEPOSIT_PRICE, "under the minimum deposit price");
        assertApproxEqRel(price, 6.26e10, 0.001e18, "0.25 USD over about 3.995 million shares");

        vm.prank(leader);
        vm.expectRevert(IOpenVault.VaultInsolvent.selector);
        vault.deposit(1000e6, type(uint256).max);
        vm.prank(alice);
        vm.expectRevert(IOpenVault.VaultInsolvent.selector);
        vault.deposit(PUT, type(uint256).max);
    }

    /// @notice Boundary: one unit of NAV under a price of 1e12 the deposit reverts; at 1e12 it is taken.
    function test_fixed_minDepositPriceBoundary() public {
        uint64 nav = _navFor(vault, MIN_DEPOSIT_PRICE);
        _setPerpBalance(vault, nav - 1);
        assertLt(vault.sharePrice(), MIN_DEPOSIT_PRICE);
        vm.prank(alice);
        vm.expectRevert(IOpenVault.VaultInsolvent.selector);
        vault.deposit(PUT, type(uint256).max);

        _setPerpBalance(vault, nav);
        assertGe(vault.sharePrice(), MIN_DEPOSIT_PRICE);
        vm.prank(alice);
        uint256 shares = vault.deposit(PUT, type(uint256).max);
        assertGt(shares, 0);
        assertApproxEqAbs(_val(alice), NET, 1, "minted at the full 19,990");
    }

    /// @notice The audit's main scenario from the lowest price a deposit is taken at (1e12, a NAV of about 4 USD):
    ///         Alice deposits 20,000, the leader's round trip costs 0.60, Alice withdraws everything. Before the fix
    ///         she received 9,995.00 at a 2-wei price; now 19,989.40, her 19,990 less her share of the fills. The
    ///         leader leaves with what his shares were worth before her deposit (about 4 USD), not half of hers.
    function test_fixed_depositAtMinPricePaysInFull() public {
        _setPerpBalance(vault, _navFor(vault, MIN_DEPOSIT_PRICE));
        uint256 leaderBefore = _val(leader);
        _depositThenOneRoundTrip();

        uint256 aliceGot = _exitAll(alice);
        emit log_named_decimal_uint("alice put in  ", PUT, 6);
        emit log_named_decimal_uint("alice received", aliceGot, 6);
        assertApproxEqAbs(aliceGot, NET - 0.6e6, 0.01e6, "19,990 less her share of the 0.60 of fills");

        _nextBlocks(vault.CORE_CREDIT_BLOCKS() + 1);
        uint256 leaderGot = _exitAll(leader);
        emit log_named_decimal_uint("leader received", leaderGot, 6);
        assertLe(leaderGot, leaderBefore, "the leader gets no part of Alice's deposit");
    }

    /// @notice If the leader stops the vault instead, the distribution rounds pay Alice the same 19,989.40 and leave
    ///         under a round's worth (DUST_USD) in the contract. Before the fix she got 9,995.00 and 9,994.66 stayed.
    function test_fixed_stopPaysInFullAndLeavesNothing() public {
        _setPerpBalance(vault, _navFor(vault, MIN_DEPOSIT_PRICE));
        uint256 aliceBefore = usdc.balanceOf(alice);
        _depositThenOneRoundTrip();
        _stop(vault);
        _distributeAll(vault, 10);
        uint256 aliceGot = usdc.balanceOf(alice) + PUT - aliceBefore;
        emit log_named_decimal_uint("alice is paid by the distribution", aliceGot, 6);
        emit log_named_decimal_uint("left in the contract             ", usdc.balanceOf(address(vault)), 6);
        assertApproxEqAbs(aliceGot, NET - 0.6e6, 0.01e6, "19,990 less her share of the 0.60 of fills");
        assertLt(usdc.balanceOf(address(vault)), vault.DUST_USD(), "under a round's worth left");
        assertEq(vault.totalOwed(), 0);
        assertEq(vault.distributeCursor(), vault.holderCount());
    }

    /// @notice Loss by price level, at the levels a deposit is now taken at (1e12, 1e13, 1e15; the leader's stake is
    ///         then about 4, 40 and 4,000 USD): Alice loses only her share of the 0.60 of fills (19,989.40 paid at the
    ///         first two, 19,989.50 at 1e15), never one part in P. (Before the fix: 50% at 2 wei, 33.33% at 3, 10% at
    ///         10.)
    function test_fixed_lossAtAnyAllowedPriceIsOnlyTheFills() public {
        uint256[3] memory levels = [uint256(1e12), 1e13, 1e15];
        for (uint256 i = 0; i < levels.length; i++) {
            uint256 snapshot = vm.snapshotState();
            uint256 leaderNav = _navFor(vault, levels[i]);
            _setPerpBalance(vault, uint64(leaderNav));
            // Her share of the vault after the deposit bears that share of the 0.60 of fills.
            uint256 expected = NET - 0.6e6 * NET / (NET + leaderNav);
            uint256 aliceBefore = usdc.balanceOf(alice);
            _depositThenOneRoundTrip();
            _exitAll(alice);
            uint256 got = usdc.balanceOf(alice) + PUT - aliceBefore;
            emit log_named_uint("price, wei          ", vault.sharePrice());
            emit log_named_decimal_uint("  19,990 pays       ", got, 6);
            assertApproxEqAbs(got, expected, 0.01e6, "only her share of the fills");
            vm.revertToState(snapshot);
        }
    }

    /// @notice The audit's supply attack: leader 9,000 in, nearly all lost (7 units left), then a deposit of a million.
    ///         The million is now refused (price 7e8). Taken at the lowest allowed price instead, it mints about 1e30
    ///         shares, eight orders of magnitude under 2^128; a waiting 30% withdrawal stores its exact fraction and the
    ///         close takes 30% of the position, not all of it.
    function test_fixed_supplyStaysUnderUint128AndCloseFractionIsExact() public {
        address carol = makeAddr("carol");
        deal(address(usdc), carol, 50_000_000e6);
        vm.prank(owner);
        factory.setPlatformEntryFee(0);
        VaultParams memory p = _params(TradingMode.Agent);
        p.performanceFeeBps = 0;
        p.entryFeeBps = 0;
        p.closeFeeBps = 0;
        p.minLeaderShareBps = 0;
        p.lockupSeconds = 0;
        p.closeSlippageBps = 100;
        p.maxDrawdownBps = 10_000;
        OpenVault agentVault = _createVault(p);
        _approveVault(agentVault, carol);
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.forcePerpLeverage(address(agentVault), HYPE_PERP, 5);

        _deposit(agentVault, leader, 9000e6);
        _setPerpBalance(agentVault, 7);
        assertLt(agentVault.sharePrice(), MIN_DEPOSIT_PRICE);
        vm.prank(carol);
        vm.expectRevert(IOpenVault.VaultInsolvent.selector);
        agentVault.deposit(1_000_000e6, type(uint256).max);

        _setPerpBalance(agentVault, _navFor(agentVault, MIN_DEPOSIT_PRICE));
        _deposit(agentVault, carol, 1_000_000e6);
        uint256 supply = agentVault.totalSupply();
        emit log_named_uint("supply after a million at the minimum price", supply);
        assertLt(supply, 1.01e30, "about 1e30 shares");
        assertLt(supply, type(uint128).max / 1e8, "eight orders of magnitude under 2^128");

        // A 4.5x long, so free USDC cannot pay carol's withdrawal and it waits for closes.
        _openHypeLong(agentVault, 180_000e8);
        _nextBlocks(agentVault.CORE_CREDIT_BLOCKS());
        int64 sziBefore = PrecompileLib.position(address(agentVault), HYPE_PERP).szi;
        assertEq(sziBefore, 180_000e2);

        uint256 shares = agentVault.balanceOf(carol) * 3 / 10;
        vm.prank(carol);
        uint256 id = agentVault.withdraw(shares, 0, new uint32[](0));
        Withdrawal memory w = agentVault.withdrawal(id);
        assertFalse(w.paid);
        assertEq(w.round, 1);
        assertEq(uint256(w.closeNum), shares, "numerator stored whole");
        assertEq(uint256(w.closeDen), supply, "denominator stored whole");

        _nextBlocks(2);
        uint32[] memory markets = new uint32[](1);
        markets[0] = HYPE_PERP;
        vm.prank(keeper);
        agentVault.closeFor(id, markets);
        _nextBlocks(2);
        int64 sziAfter = PrecompileLib.position(address(agentVault), HYPE_PERP).szi;
        uint256 closedBps = uint256(uint64(sziBefore - sziAfter)) * BPS / uint256(uint64(sziBefore));
        emit log_named_uint("position closed, bps", closedBps);
        assertApproxEqAbs(closedBps, shares * BPS / supply, 1, "30% of the position, not all of it");
        assertGt(sziAfter, 0, "most of the position is left");
    }
}
