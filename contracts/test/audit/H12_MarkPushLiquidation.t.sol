// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {console2} from "forge-std/console2.sol";

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {IOpenVault} from "../../src/interfaces/IOpenVault.sol";
import {TradingMode, VaultParams} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @title  H-12 regression: the total perp exposure of a strict vault is capped at 3 x NAV, so a pushed mark of a
///         few percent no longer liquidates it.
/// @notice Finding (commit 066aded): `_checkOrder` capped each order at `maxOrderNotionalBps` of NAV (up to 100%) but
///         not the position the orders add up to, so ten in-band orders built 10 x NAV on a market with 10x maximum
///         leverage. HyperCore's liquidation, at the mark and outside the vault's band, then came at a mark move of
///         X* = (1 - L/2m) / (L x (1 - 1/2m)) = 5.3% at L = m = 10, one block, long before the ten-minute drawdown
///         stop.
///
///         Fix: `CoreOrders.checkOrder` refuses a perp order once the perp notional with it would pass
///         MAX_EXPOSURE_BPS = 30,000 (3 x NAV), with `OrderTooLarge(exposure, cap)`.
///
///         Scenario kept from the PoC (strict vault, band 2%, order cap 100% of NAV, market with 10x maximum
///         leverage): Alice deposits 10,000 USDC and the leader places NAV-sized orders one block apart. The third
///         order, which would cross 3 x NAV, is refused, and so is every later one; the leader can only top up to
///         just under the cap. At L = 3 the liquidation distance is X* = 0.85 / 2.85 = 29.8%: the 5% and 5.5% pushes
///         of the PoC leave the position whole and cost the NAV only L x X = 15% and 16.5% on paper.
///
///         Still open (`test_open_sameBlockOrdersBypassExposureCap`): the cap reads the block-start position, so ten
///         NAV-sized orders sent in ONE block all pass, build 10 x NAV, and the 5.5% push liquidates again.
/// @dev    HyperCore behaviour assumed (from the HyperCore docs, not from a live chain), as in the PoC:
///           - an account is liquidated when its account value falls under the maintenance margin, notional / (2 x
///             maximum leverage), with the position valued at the mark;
///           - account value (precompile 0x80F) = balance + size x (mark - entry); withdrawable (0x803) = account
///             value - max(initial margin, 10% of notional), the initial margin at the market's 10x.
///         The simulator's liquidation test is the documented one (`isLiquidatable`, run at the start of every
///         block). The simulator's own account value divides PnL by the leverage, so 0x80F and 0x803 are answered
///         with the rules above from the simulator's balance, position and mark (`_syncCore`).
contract H12MarkPushLiquidationTest is VaultTestBase {
    uint64 internal constant PX = 25e8;
    /// @dev Leverage HyperCore margins the position at: the simulator's HYPE perp allows 10x.
    uint256 internal constant CORE_LEVERAGE = 10;
    /// @dev CoreOrders.MAX_EXPOSURE_BPS: total perp notional at most 3 x NAV.
    uint256 internal constant MAX_EXPOSURE_BPS = 30_000;

    function setUp() public override {
        super.setUp();
        _fund(alice, 1_000_000e6);
        _fund(leader, 1_000_000e6);
        vm.deal(leader, 1000e18);
    }

    /*//////////////////////////////////////////////////////////////
                                HELPERS
    //////////////////////////////////////////////////////////////*/

    function _none() internal pure returns (uint32[] memory) {
        return new uint32[](0);
    }

    function _vault() internal returns (OpenVault vault) {
        VaultParams memory params = _params(TradingMode.Strict);
        params.closeFeeBps = 0;
        params.performanceFeeBps = 0;
        params.lockupSeconds = 0;
        // The widest band the factory allows.
        params.priceBandBps = 200;
        // One order may be the whole NAV.
        params.maxOrderNotionalBps = 10_000;
        vault = _createVault(params);
    }

    /// @dev Size (1e8 units, whole 0.01 HYPE) of a buy worth `bps` of the NAV at 25 USD.
    function _size(OpenVault vault, uint256 bps) internal view returns (uint64) {
        return uint64(uint256(vault.netAssets()) * bps / 10_000 * 4 / 1e6 * 1e6);
    }

    /// @dev Notional (6 decimals) the vault's order check counts for a buy of `sz` at 25 USD.
    function _notional(uint64 sz) internal pure returns (uint256) {
        return uint256(sz) * PX / 1e10;
    }

    /// @dev Leader's buy of `sz` at the oracle price; lets it fill and answers 0x80F / 0x803 again.
    function _buy(OpenVault vault, uint64 sz) internal {
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, true, PX, sz, false, 3, 0);
        _nextBlocks(1);
        _syncCore(vault);
    }

    /// @dev The leader's next order, of `sz`, is refused by the exposure cap with the exact numbers.
    function _expectCapped(OpenVault vault, uint64 sz) internal {
        uint256 exposure = PrecompileLib.accountMarginSummary(0, address(vault)).ntlPos + _notional(sz);
        uint256 cap = uint256(vault.netAssets()) * MAX_EXPOSURE_BPS / 10_000;
        assertGt(exposure, cap);
        vm.prank(leader);
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.OrderTooLarge.selector, exposure, cap));
        vault.placeOrder(HYPE_PERP, true, PX, sz, false, 3, 0);
    }

    function _priceAtOracle(OpenVault vault) internal {
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
        // The simulator's leverage only feeds its own summary, which the test answers itself; 50 keeps its unsigned
        // arithmetic from underflowing at the market's maximum.
        CoreSimulatorLib.forcePerpLeverage(address(vault), HYPE_PERP, 50);
    }

    /// @dev The leader goes as long as the cap allows: three orders of 99% of the NAV, 2.97 x NAV.
    function _buildLongAtCap(OpenVault vault) internal {
        _priceAtOracle(vault);
        for (uint256 i = 0; i < 3; i++) {
            _buy(vault, _size(vault, 9900));
        }
        _nextBlocks(vault.CORE_CREDIT_BLOCKS() + 1);
        _syncCore(vault);
    }

    /// @dev Answers 0x80F and 0x803 for the vault by HyperCore's documented rules, from the simulator's own balance,
    ///      position and mark (a long).
    function _syncCore(OpenVault vault) internal returns (PrecompileLib.AccountMarginSummary memory s) {
        uint64 balance = hyperCore.readPerpBalance(address(vault), 0);
        PrecompileLib.Position memory pos = PrecompileLib.position(address(vault), HYPE_PERP);
        uint64 notional = uint64(pos.szi) * PrecompileLib.markPx(HYPE_PERP);
        s.accountValue = int64(balance) + int64(notional) - int64(pos.entryNtl);
        s.marginUsed = uint64(notional / CORE_LEVERAGE);
        s.ntlPos = notional;
        s.rawUsd = s.accountValue - int64(notional);
        vm.mockCall(
            HLConstants.ACCOUNT_MARGIN_SUMMARY_PRECOMPILE_ADDRESS, abi.encode(uint32(0), address(vault)), abi.encode(s)
        );
        uint256 required = Math.max(uint256(notional) / CORE_LEVERAGE, uint256(notional) / 10);
        uint256 value = s.accountValue > 0 ? uint256(uint64(s.accountValue)) : 0;
        uint64 free = value > required ? uint64(value - required) : 0;
        vm.mockCall(HLConstants.WITHDRAWABLE_PRECOMPILE_ADDRESS, abi.encode(address(vault)), abi.encode(free));
    }

    /// @dev The mark alone moves; the oracle stays at 25 USD.
    function _setMark(OpenVault vault, uint256 bpsOfOracle) internal {
        CoreSimulatorLib.setMarkPx(HYPE_PERP, uint64(uint256(HYPE_ORACLE_RAW) * bpsOfOracle / 10_000));
        _syncCore(vault);
    }

    function _position(OpenVault vault) internal view returns (int64) {
        return PrecompileLib.position(address(vault), HYPE_PERP).szi;
    }

    /// @dev X* = (1 - L/2m) / (L x (1 - 1/2m)) in bps, with L in bps of the NAV and m = CORE_LEVERAGE.
    function _liquidationDistanceBps(uint256 leverageBps) internal pure returns (uint256) {
        uint256 m2 = 2 * CORE_LEVERAGE;
        return (10_000 * m2 - leverageBps) * 10_000 / (leverageBps * (m2 - 1));
    }

    /*//////////////////////////////////////////////////////////////
                                 TESTS
    //////////////////////////////////////////////////////////////*/

    /// @notice The PoC's ten NAV-sized orders: two fill, the third (to 3 x NAV plus the fees) and every later one is
    ///         refused with `OrderTooLarge(exposure, 3 x NAV)`. The position stays at 2 x NAV, and topping up to just
    ///         under the cap leaves it at most 3 x NAV.
    function test_fixed_tenOrdersCannotPassThreeTimesNav() public {
        OpenVault vault = _vault();
        _deposit(vault, alice, 10_000e6);
        _priceAtOracle(vault);

        _buy(vault, _size(vault, 10_000));
        _buy(vault, _size(vault, 10_000));
        // Orders 3 to 10: each would take the position past 3 x NAV.
        for (uint256 i = 2; i < 10; i++) {
            _expectCapped(vault, _size(vault, 10_000));
            _nextBlocks(1);
            _syncCore(vault);
        }
        uint256 nav = uint256(vault.netAssets());
        uint256 notional = PrecompileLib.accountMarginSummary(0, address(vault)).ntlPos;
        assertApproxEqRel(notional, 2 * nav, 0.001e18, "two orders filled, eight refused");

        // The leader can top up to the cap, no further.
        uint256 room = (nav * MAX_EXPOSURE_BPS / 10_000 - notional) * 998 / 1000; // fees lower the NAV a little
        uint64 topUp = uint64(room * 1e10 / PX / 1e6 * 1e6);
        _buy(vault, topUp);
        nav = uint256(vault.netAssets());
        notional = PrecompileLib.accountMarginSummary(0, address(vault)).ntlPos;
        assertLe(notional, nav * MAX_EXPOSURE_BPS / 10_000, "at most 3 x NAV");
        assertGe(notional, nav * 29_900 / 10_000, "the cap is reachable");
        _expectCapped(vault, 1e8); // not even 1 HYPE more
    }

    /// @notice The PoC's pushes at the cap: 2.97 x NAV long, the vault's own sell 5.5% under the oracle is still
    ///         refused by the band, and the mark pushed 5% then 5.5% down leaves the position whole. The NAV is down
    ///         L x X (14.9% and 16.3%) on paper, not liquidated; the drawdown stop (20%) has not been reached.
    function test_fixed_markPushOfFiveAndAHalfPercentNoLongerLiquidates() public {
        OpenVault vault = _vault();
        _deposit(vault, alice, 10_000e6);
        _buildLongAtCap(vault);
        uint256 nav0 = uint256(vault.netAssets());
        int64 size = _position(vault);
        uint256 notional = PrecompileLib.accountMarginSummary(0, address(vault)).ntlPos;
        assertApproxEqRel(notional, nav0 * 297 / 100, 0.001e18, "2.97 x NAV");
        console2.log("NAV (USDC)", nav0 / 1e6);
        console2.log("position notional at the cap (USDC)", notional / 1e6);

        // The band still works for the vault's own orders: a sell 5.5% under the oracle is refused.
        vm.prank(leader);
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.PriceOutOfBand.selector, uint64(23.625e8), uint256(25e8)));
        vault.placeOrder(HYPE_PERP, false, 23.625e8, 1e8, true, 3, 0);

        // The mark 5% down: L x X = 14.85% of the NAV on paper; the account holds.
        _setMark(vault, 9500);
        _nextBlocks(1);
        _syncCore(vault);
        assertEq(_position(vault), size);
        assertApproxEqRel(uint256(vault.netAssets()), nav0 * (10_000 - 1485) / 10_000, 0.002e18);

        // 5.5% down, where the PoC's 10x vault was liquidated: still whole.
        _setMark(vault, 9450);
        assertFalse(hyperCore.isLiquidatable(address(vault)));
        _nextBlocks(1);
        _syncCore(vault);
        assertEq(_position(vault), size, "not liquidated");
        assertApproxEqRel(uint256(vault.netAssets()), nav0 * (10_000 - 1634) / 10_000, 0.002e18);
        // Below the 20% drawdown limit, so the stop is not due either: nothing has been sold.
        vm.prank(keeper);
        vm.expectRevert(IOpenVault.EmergencyConditionNotMet.selector);
        vault.triggerEmergency(0, _none(), _none(), new uint64[](0));
    }

    /// @notice The liquidation distance at the cap matches X* = (1 - L/20) / (0.95 L): 2,982 bps at L = 3 (526 at
    ///         L = 10), and about 3,016 bps for the 2.97 x NAV the leader can actually reach, over five times the 5.5%
    ///         push that liquidated the PoC's 10x vault. The simulator's liquidation test flips there and not before;
    ///         by then the drawdown stop (20%) has long been due.
    function test_fixed_liquidationDistanceAtCapIsAboutThirtyPercent() public {
        assertEq(_liquidationDistanceBps(30_000), 2982);
        assertEq(_liquidationDistanceBps(100_000), 526);

        OpenVault vault = _vault();
        _deposit(vault, alice, 10_000e6);
        _buildLongAtCap(vault);
        uint256 equity = hyperCore.readPerpBalance(address(vault), 0);
        uint256 notional = PrecompileLib.accountMarginSummary(0, address(vault)).ntlPos;
        uint256 leverageBps = notional * 10_000 / equity;
        assertLe(leverageBps, MAX_EXPOSURE_BPS);

        // equity - notional x X < notional x (1 - X) / 20
        uint256 distance = (equity - notional / 20) * 10_000 / (notional * 95 / 100);
        assertApproxEqAbs(distance, _liquidationDistanceBps(leverageBps), 15, "X* less fees");
        assertGe(distance, 2900, "a push of 29% or more is needed");
        assertGt(distance, 550 * 5, "over five times the PoC's 5.5%");

        _setMark(vault, 10_000 - distance + 20);
        assertFalse(hyperCore.isLiquidatable(address(vault)));
        _setMark(vault, 10_000 - distance - 20);
        assertTrue(hyperCore.isLiquidatable(address(vault)));
        console2.log("L (bps of NAV) at the cap", leverageBps);
        console2.log("liquidated when the mark is this many bps lower", distance);
    }

    /// @notice Fixed: orders sent in one block are counted against each other (the cap adds the opening IOCs the
    ///         positions do not show yet), so ten NAV-sized orders in one block stop at the fourth, the position stays
    ///         at most 3 x NAV and the PoC's 5.5% push does not liquidate it.
    function test_fixed_sameBlockOrdersCountedAgainstTheCap() public {
        OpenVault vault = _vault();
        _deposit(vault, alice, 10_000e6);
        _priceAtOracle(vault);
        uint256 nav0 = uint256(vault.netAssets());
        uint64 sz = _size(vault, 10_000);
        for (uint256 i = 0; i < 10; i++) {
            vm.prank(leader);
            if (i >= 3) vm.expectPartialRevert(IOpenVault.OrderTooLarge.selector);
            vault.placeOrder(HYPE_PERP, true, PX, sz, false, 3, 0);
        }
        _nextBlocks(vault.CORE_CREDIT_BLOCKS() + 1);
        _syncCore(vault);
        uint256 notional = PrecompileLib.accountMarginSummary(0, address(vault)).ntlPos;
        assertLe(notional, 3 * nav0, "under the 3 x NAV cap");

        _setMark(vault, 9450);
        assertFalse(hyperCore.isLiquidatable(address(vault)), "a 5.5% push no longer liquidates");
    }

    /// @notice Resting opening orders count too, until `cancelOrder` releases them: GTC buys under the market cannot
    ///         add up past the cap while they wait to fill.
    function test_fixed_restingOrdersCountedUntilReleased() public {
        OpenVault vault = _vault();
        _deposit(vault, alice, 10_000e6);
        _priceAtOracle(vault);
        uint64 sz = _size(vault, 10_000);
        for (uint128 i = 1; i <= 4; i++) {
            vm.prank(leader);
            if (i == 4) vm.expectPartialRevert(IOpenVault.OrderTooLarge.selector);
            vault.placeOrder(HYPE_PERP, true, PX * 99 / 100, sz, false, 2, i);
            _nextBlocks(vault.CORE_CREDIT_BLOCKS() + 1);
        }
        // Without its own client id a resting opening order cannot be released, so it is refused.
        vm.prank(leader);
        vm.expectRevert(IOpenVault.CloidRequired.selector);
        vault.placeOrder(HYPE_PERP, true, PX * 99 / 100, 1e8, false, 2, 0);
        // Cancelling one releases its notional.
        vm.prank(leader);
        vault.cancelOrder(HYPE_PERP, 1);
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, true, PX * 99 / 100, sz, false, 2, 5);
    }
}
