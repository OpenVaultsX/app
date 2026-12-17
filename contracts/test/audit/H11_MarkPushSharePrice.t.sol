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

/// @title  H-11 (and M-3) regression: shares no longer change hands at a pushed mark, and what a push within the band
///         can move is bounded by f x L x X with L <= 3 and X <= 1%.
/// @notice Finding (commit 066aded): the share price follows the perp account value, which HyperCore computes at the
///         mark. On a thin market the mark can stand X away from the oracle; a holder with share f who withdraws
///         then (or an outsider who deposits on a low mark) moved f x L x X of the NAV from the holders who stay,
///         with L the position in NAVs and nothing capping L. The PoC built 5 x NAV, pushed the mark 10% up, and a
///         second address of the leader took 7,495 USDC out for 5,000 in; Alice's 9,992 became 7,720.
///
///         Fixes:
///           - a strict vault refuses deposits and withdrawals with `MarkOffOracle(markPx, oraclePx)` while a listed
///             perp it holds a position in has its mark more than MARK_BAND_BPS = 100 (1%) from its oracle
///             (`CoreOrders.requireMarksNearOracle`);
///           - total perp notional is capped at MAX_EXPOSURE_BPS = 30,000 (3 x NAV) by `CoreOrders.checkOrder`,
///             with `OrderTooLarge(exposure, cap)`.
///
///         Scenarios kept from the PoC, adapted where the new rules require it: the 5 x NAV long stops at the third
///         order, so the push tests run at the cap (2.97 x NAV, three orders of 99% of the NAV); a 10% push now
///         refuses the withdrawal and the deposit; a push within 1% at <= 3x is allowed and its effect is asserted
///         against the bound f x L x X (at most 0.2 x 3 x 1% = 0.6% of the NAV, 75 bps of the stayers' money).
///
///         Still open (`test_open_sameBlockOrdersLiftDepositBound`): the cap reads the block-start position, so
///         orders sent in one block are not counted against each other and L can again reach 10.
/// @dev    HyperCore behaviour assumed (from the HyperCore docs, not from a live chain), as in the PoC:
///           - account value (precompile 0x80F) = balance + size x (mark - entry);
///           - withdrawable (precompile 0x803) = account value - max(initial margin, 10% of notional), the initial
///             margin at the market's 10x;
///           - a reduce-only IOC with no bid at its limit fills nothing.
///         The simulator has no order book: a perp order fills in full at the mark when its limit crosses the mark.
///         The simulator's own account value divides PnL by the leverage, so for the leveraged tests 0x80F and 0x803
///         are answered with the rules above from the simulator's balance, position and mark (`_syncCore`).
contract H11MarkPushSharePriceTest is VaultTestBase {
    uint64 internal constant PX = 25e8;
    /// @dev Leverage HyperCore margins the position at: the simulator's HYPE perp allows 10x.
    uint256 internal constant CORE_LEVERAGE = 10;
    uint256 internal constant SCALE = 1e30;
    /// @dev CoreOrders.MAX_EXPOSURE_BPS and OpenVaultQueue.MARK_BAND_BPS.
    uint256 internal constant MAX_EXPOSURE_BPS = 30_000;
    uint256 internal constant MARK_BAND_BPS = 100;
    /// @dev HYPE has szDecimals = 2: `MarkOffOracle` carries prices as raw x 10^(2 + 2).
    uint256 internal constant PX_SCALE = 1e4;

    /// @dev A second address of the leader's: an ordinary depositor as far as the vault can tell.
    address internal second = makeAddr("leaderSecondAddress");
    address internal mallory = makeAddr("mallory");

    function setUp() public override {
        super.setUp();
        _fund(alice, 1_000_000e6);
        _fund(second, 1_000_000e6);
        _fund(mallory, 1_000_000e6);
        _fund(leader, 1_000_000e6);
        vm.deal(leader, 1000e18);
    }

    /*//////////////////////////////////////////////////////////////
                                HELPERS
    //////////////////////////////////////////////////////////////*/

    function _none() internal pure returns (uint32[] memory) {
        return new uint32[](0);
    }

    function _vault(uint16 closeFeeBps, uint16 performanceFeeBps, uint32 lockup) internal returns (OpenVault vault) {
        VaultParams memory params = _params(TradingMode.Strict);
        params.closeFeeBps = closeFeeBps;
        params.performanceFeeBps = performanceFeeBps;
        params.lockupSeconds = lockup;
        // The widest band the factory allows.
        params.priceBandBps = 200;
        // One order may be the whole NAV.
        params.maxOrderNotionalBps = 10_000;
        vault = _createVault(params);
        _approveVault(vault, second);
        _approveVault(vault, mallory);
    }

    function _priceAtOracle(OpenVault vault) internal {
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
        // The simulator's leverage only feeds its own summary, which the test answers itself; 50 keeps its unsigned
        // arithmetic from underflowing at the market's maximum.
        CoreSimulatorLib.forcePerpLeverage(address(vault), HYPE_PERP, 50);
    }

    /// @dev Size (1e8 units, whole 0.01 HYPE) of a buy worth `bps` of the NAV at 25 USD.
    function _sizeOf(OpenVault vault, uint256 bps) internal view returns (uint64) {
        return uint64(uint256(vault.netAssets()) * bps / 10_000 * 4 / 1e6 * 1e6);
    }

    /// @dev The leader builds a long with `orders` orders of 99% of the NAV each, one block apart, at the oracle
    ///      price: L = 0.99 x `orders`, at most 2.97 under the 3 x NAV cap.
    function _buildLong(OpenVault vault, uint256 orders) internal {
        _priceAtOracle(vault);
        for (uint256 i = 0; i < orders; i++) {
            uint64 sz = _sizeOf(vault, 9900);
            vm.prank(leader);
            vault.placeOrder(HYPE_PERP, true, PX, sz, false, 3, 0);
            _nextBlocks(1);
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
        CoreSimulatorLib.setMarkPx(HYPE_PERP, _markRaw(bpsOfOracle));
        _syncCore(vault);
    }

    function _markRaw(uint256 bpsOfOracle) internal pure returns (uint64) {
        return uint64(uint256(HYPE_ORACLE_RAW) * bpsOfOracle / 10_000);
    }

    /// @dev The error a deposit or withdrawal gets while the mark stands at `bpsOfOracle` of the 25 USD oracle.
    function _markOff(uint256 bpsOfOracle) internal pure returns (bytes memory) {
        return abi.encodeWithSelector(
            IOpenVault.MarkOffOracle.selector,
            uint256(_markRaw(bpsOfOracle)) * PX_SCALE,
            uint256(HYPE_ORACLE_RAW) * PX_SCALE
        );
    }

    function _worth(OpenVault vault, uint256 shares) internal view returns (uint256) {
        return Math.mulDiv(shares, vault.sharePrice(), SCALE);
    }

    function _size(OpenVault vault) internal view returns (int64) {
        return PrecompileLib.position(address(vault), HYPE_PERP).szi;
    }

    function _leverageBps(OpenVault vault) internal view returns (uint256) {
        return PrecompileLib.accountMarginSummary(0, address(vault)).ntlPos * 10_000 / uint256(vault.netAssets());
    }

    /// @dev `who` withdraws `shares` while the mark stands at `bpsOfOracle`; the push ends before HyperCore runs the
    ///      vault's IOC, the free margin lands, anyone processes the withdrawal and, after CORE_CREDIT_BLOCKS, settles
    ///      the closing cost. Returns what `who` received.
    function _withdrawAtMark(OpenVault vault, address who, uint256 shares, uint256 bpsOfOracle)
        internal
        returns (uint256 got)
    {
        uint32[] memory markets = _markets(vault);
        uint256 before = usdc.balanceOf(who);
        _setMark(vault, bpsOfOracle);
        vm.prank(who);
        uint256 id = vault.withdraw(shares, 0, markets);
        _setMark(vault, 10_000);
        for (uint256 i = 0; i < 3; i++) {
            _nextBlocks(i == 0 ? 2 : vault.CORE_CREDIT_BLOCKS() + 1);
            _syncCore(vault);
            vm.prank(keeper);
            vault.processWithdrawal(id, markets);
        }
        assertTrue(_paid(vault, id), "paid");
        got = usdc.balanceOf(who) - before;
    }

    /*//////////////////////////////////////////////////////////////
                                 TESTS
    //////////////////////////////////////////////////////////////*/

    /// @notice The PoC's 5 x NAV build: five orders each the whole NAV. Two fill; the third, which would cross
    ///         3 x NAV, is refused with `OrderTooLarge(exposure, 3 x NAV)`, and so are the fourth and the fifth.
    function test_fixed_buildingFiveTimesNavRefusedAtThirdOrder() public {
        OpenVault vault = _vault(0, 0, 0);
        _deposit(vault, alice, 10_000e6);
        _deposit(vault, second, 5000e6);
        _priceAtOracle(vault);
        for (uint256 i = 0; i < 5; i++) {
            uint64 sz = _sizeOf(vault, 10_000);
            uint256 exposure = PrecompileLib.accountMarginSummary(0, address(vault)).ntlPos + uint256(sz) * PX / 1e10;
            uint256 cap = uint256(vault.netAssets()) * MAX_EXPOSURE_BPS / 10_000;
            if (i >= 2) {
                assertGt(exposure, cap);
                vm.expectRevert(abi.encodeWithSelector(IOpenVault.OrderTooLarge.selector, exposure, cap));
            }
            vm.prank(leader);
            vault.placeOrder(HYPE_PERP, true, PX, sz, false, 3, 0);
            _nextBlocks(1);
        }
        _nextBlocks(vault.CORE_CREDIT_BLOCKS() + 1);
        _syncCore(vault);
        assertApproxEqAbs(_leverageBps(vault), 20_000, 10, "2 x NAV: the third to fifth orders were refused");
    }

    /// @notice The PoC's main scenario at the cap: Alice 10,000, the second address 5,000, a 2.97 x NAV long, the mark
    ///         10% up. The withdrawal reverts with `MarkOffOracle(27.5, 25)`, and so does one at 1.01% up. Once the
    ///         mark is back the second address leaves with what it put in, less the fill fees, and Alice is whole.
    function test_fixed_withdrawalAtRaisedMarkRefused() public {
        OpenVault vault = _vault(0, 0, 0);
        uint256 aliceShares = _deposit(vault, alice, 10_000e6);
        uint256 secondShares = _deposit(vault, second, 5000e6);
        _buildLong(vault, 3);
        assertApproxEqAbs(_leverageBps(vault), 29_700, 10);
        uint256 fairSecond = _worth(vault, secondShares);
        uint256 fairAlice = _worth(vault, aliceShares);
        uint32[] memory markets = _markets(vault);

        // The share price would read 1 + 2.97 x 10% = 1.297; nobody can trade shares at it.
        _setMark(vault, 11_000);
        assertApproxEqRel(vault.sharePrice(), 1.297e18, 0.002e18);
        vm.prank(second);
        vm.expectRevert(_markOff(11_000));
        vault.withdraw(secondShares, 0, markets);
        // Just past the 1% band.
        _setMark(vault, 10_101);
        vm.prank(second);
        vm.expectRevert(_markOff(10_101));
        vault.withdraw(secondShares, 0, markets);

        // The push ends: the withdrawal goes through at the fair price.
        uint256 got = _withdrawAtMark(vault, second, secondShares, 10_000);
        assertApproxEqRel(got, fairSecond, 0.001e18, "paid at the fair price");
        assertApproxEqRel(got, 5000e6, 0.002e18, "5,000 less its part of the fill fees");
        assertGe(_worth(vault, aliceShares) + 1e6, fairAlice, "alice loses nothing");
    }

    /// @notice The PoC's deposit side at the cap: the mark 10% low (and 1.01% low) refuses an outsider's deposit
    ///         with `MarkOffOracle`; the existing holder keeps her worth.
    function test_fixed_depositAtLoweredMarkRefused() public {
        OpenVault vault = _vault(10, 2000, 0);
        uint256 aliceShares = _deposit(vault, alice, 10_000e6);
        _buildLong(vault, 3);
        uint256 fairAlice = _worth(vault, aliceShares);

        _setMark(vault, 9000);
        vm.prank(mallory);
        vm.expectRevert(_markOff(9000));
        vault.deposit(10_000e6, type(uint256).max);
        _setMark(vault, 9899);
        vm.prank(mallory);
        vm.expectRevert(_markOff(9899));
        vault.deposit(10_000e6, type(uint256).max);

        _setMark(vault, 10_000);
        assertEq(vault.balanceOf(mallory), 0);
        assertApproxEqAbs(_worth(vault, aliceShares), fairAlice, 1e6);
    }

    /// @notice What a push within the band can still move: f = 20% of the shares leave at a mark X above the oracle,
    ///         X = 0.5% and 1% (the edge of the band), at L = 0.99 / 1.98 / 2.97. At the request the stayers are short
    ///         f x L x X of the NAV (the PoC's rule), at most 0.2 x 3 x 1% = 0.6% of the NAV = 75 bps of their money,
    ///         against 2,501 bps at L = 5, X = 20% in the PoC. Their final loss, after the closing cost is settled,
    ///         is no larger.
    function test_fixed_pushWithinBandBoundsHoldersLoss() public {
        uint256[2] memory moves = [uint256(50), MARK_BAND_BPS];
        for (uint256 orders = 1; orders <= 3; orders++) {
            for (uint256 x = 0; x < moves.length; x++) {
                _lossAtPush(orders, moves[x]);
            }
        }
    }

    /// @dev One run of `test_fixed_pushWithinBandBoundsHoldersLoss`: L = 0.99 x `orders`, the mark `move` bps up.
    function _lossAtPush(uint256 orders, uint256 move) internal {
        OpenVault vault = _vault(0, 0, 0);
        uint256 aliceShares = _deposit(vault, alice, 7000e6);
        uint256 secondShares = _deposit(vault, second, 2000e6);
        _buildLong(vault, orders);
        uint256 leverage = _leverageBps(vault);
        assertLe(leverage, MAX_EXPOSURE_BPS);
        uint256 fairSecond = _worth(vault, secondShares);
        uint256 fairStayers = uint256(vault.netAssets()) - fairSecond;
        uint256 fairAlice = _worth(vault, aliceShares);

        _setMark(vault, 10_000 + move);
        uint32[] memory markets = _markets(vault);
        vm.prank(second);
        uint256 id = vault.withdraw(secondShares, 0, markets);
        _setMark(vault, 10_000);

        // What is owed is out of the NAV from the request on.
        uint256 loss = fairStayers - uint256(vault.netAssets());
        uint256 rule = fairSecond * leverage * move / 1e8;
        assertApproxEqRel(loss, rule, 0.03e18, "f x L x X of the NAV");
        assertLe(loss, fairStayers * 75 / 10_000, "at most 75 bps of the stayers' money");

        // Let the closes run and the cost settle: the stayers end no worse off.
        for (uint256 i = 0; i < 3; i++) {
            _nextBlocks(i == 0 ? 2 : vault.CORE_CREDIT_BLOCKS() + 1);
            _syncCore(vault);
            vm.prank(keeper);
            vault.processWithdrawal(id, markets);
        }
        uint256 aliceLoss = _lossOf(vault, aliceShares, fairAlice);
        assertLe(aliceLoss, rule * 7 / 8 + 1e6, "alice's final loss within her part of f x L x X");
        // In the simulator the closing IOC (limit 2% under the pushed mark) fills at the oracle, so the measured
        // closing cost comes off the leaver's hold and Alice ends whole. With no bid within the limit the IOC fills
        // nothing, the hold is refunded, and the loss stays at the request-time f x L x X asserted above.
        assertLe(aliceLoss, 0.01e6, "the closing cost claws the push back");
        _logLoss(leverage, move, loss * 10_000 / fairStayers, aliceLoss);
    }

    /// @dev How much less `shares` are worth now than `fair` (0 if more).
    function _lossOf(OpenVault vault, uint256 shares, uint256 fair) internal view returns (uint256) {
        uint256 worth = _worth(vault, shares);
        return fair > worth ? fair - worth : 0;
    }

    function _logLoss(uint256 leverage, uint256 move, uint256 shortBps, uint256 aliceLoss) internal pure {
        console2.log(
            string.concat(
                "  L = ",
                vm.toString(leverage),
                " bps  X = ",
                vm.toString(move),
                " bps  stayers short at the request = ",
                vm.toString(shortBps),
                " bps; alice's final loss (USDC, 6 dec) = ",
                vm.toString(aliceLoss)
            )
        );
    }

    /// @notice The PoC's "every brake at its maximum" run (7-day lock-up, 1% close fee, 20% performance fee), with the
    ///         push now at the edge of the band (1%) and the position at the cap (2.97 x NAV). The most the second
    ///         address could gain is f x L x X = 5,000 x 2.97% = 148.5 before fees (+1,739 net in the PoC). Here its
    ///         closes fill at the oracle and the close fee and the measured closing cost come off its payout: it
    ///         receives about 4,818 for shares fairly worth about 4,998, and Alice loses nothing.
    function test_fixed_withdrawalAtBandEdgeWithAllBrakesAtMaximum() public {
        OpenVault vault = _vault(100, 2000, 7 days);
        uint256 aliceShares = _deposit(vault, alice, 10_000e6);
        uint256 secondShares = _deposit(vault, second, 5000e6);
        _buildLong(vault, 3);
        uint32[] memory markets = _markets(vault);

        uint64 lockedUntil = vault.lockedUntil(second);
        vm.prank(second);
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.SharesLocked.selector, lockedUntil));
        vault.withdraw(secondShares, 0, markets);
        vm.warp(lockedUntil);
        _nextBlocks(1);
        _syncCore(vault);

        uint256 fairSecond = _worth(vault, secondShares);
        uint256 fairAlice = _worth(vault, aliceShares);
        // Still refused beyond the band.
        _setMark(vault, 11_000);
        vm.prank(second);
        vm.expectRevert(_markOff(11_000));
        vault.withdraw(secondShares, 0, markets);

        uint256 got = _withdrawAtMark(vault, second, secondShares, 10_000 + MARK_BAND_BPS);
        uint256 aliceNow = _worth(vault, aliceShares);
        uint256 aliceLoss = fairAlice > aliceNow ? fairAlice - aliceNow : 0;
        console2.log("all brakes at maximum, 1% push: second address received (USDC, 6 dec)", got);
        console2.log("  fair worth of its shares (USDC, 6 dec)", fairSecond);
        console2.log("  alice lost (USDC, 6 dec)", aliceLoss);
        assertLe(got, fairSecond + fairSecond * 297 / 10_000, "gain at most f x L x X");
        assertLt(got, fairSecond - 150e6, "the push does not pay: fees and closing cost exceed it");
        assertApproxEqRel(got, 4818e6, 0.005e18);
        assertLe(aliceLoss, 1e6, "alice loses nothing");
    }

    /// @notice The PoC's outsider deposit with an honest leader, at the cap and with the mark 1% low (the most the
    ///         band lets through; the PoC used 10%). The band does not stop this one, and no closing cost claws it
    ///         back: the outsider's shares are worth D x NAV x L x X / (NAV x (1 - L x X) + D) = about 158 more than
    ///         she paid, and after the 20% performance fee and the 10 bps close fee she leaves with about +108
    ///         (+1,470 in the PoC). Alice loses about 129 of 10,000 (1,679 in the PoC), within L x X = 2.97% of her
    ///         worth.
    function test_fixed_depositAtBandEdgeBounded() public {
        OpenVault vault = _vault(10, 2000, 0);
        uint256 aliceShares = _deposit(vault, alice, 10_000e6);
        _buildLong(vault, 3);
        uint256 fairAlice = _worth(vault, aliceShares);
        (uint256 got, uint256 aliceLoss) = _depositAtLowMarkAndLeave(vault, aliceShares, fairAlice);
        assertLe(got, 10_000e6 + 297e6, "gain at most D x L x X");
        assertLe(aliceLoss, fairAlice * 297 / 10_000, "alice's loss at most L x X of her worth");
        assertApproxEqRel(got - 10_000e6, 108e6, 0.05e18);
        assertApproxEqRel(aliceLoss, 129e6, 0.05e18);
    }

    /// @notice Fixed: the exposure cap counts opening orders sent this block (and those not yet in the positions), so
    ///         ten NAV-sized orders in one block stop at the fourth and L stays at most 3, where the bound above holds.
    function test_fixed_sameBlockOrdersCountedAgainstTheCap() public {
        OpenVault vault = _vault(10, 2000, 0);
        _deposit(vault, alice, 10_000e6);
        _priceAtOracle(vault);
        uint64 sz = _sizeOf(vault, 10_000);
        for (uint256 i = 0; i < 3; i++) {
            vm.prank(leader);
            vault.placeOrder(HYPE_PERP, true, PX, sz, false, 3, 0);
        }
        vm.prank(leader);
        vm.expectPartialRevert(IOpenVault.OrderTooLarge.selector);
        vault.placeOrder(HYPE_PERP, true, PX, sz, false, 3, 0);
        _nextBlocks(vault.CORE_CREDIT_BLOCKS() + 1);
        _syncCore(vault);
        // The fills' fees lower the NAV a little after the check.
        assertLe(_leverageBps(vault), MAX_EXPOSURE_BPS + 50, "at most 3 x NAV");
    }

    /// @dev Mallory deposits 10,000 while the mark stands 1% under the oracle, the mark returns, and she withdraws
    ///      everything. Returns what she received and how much Alice's shares lost against `fairAlice`.
    function _depositAtLowMarkAndLeave(OpenVault vault, uint256 aliceShares, uint256 fairAlice)
        internal
        returns (uint256 got, uint256 aliceLoss)
    {
        uint32[] memory markets = _markets(vault);
        _setMark(vault, 10_000 - MARK_BAND_BPS);
        vm.prank(mallory);
        uint256 shares = vault.deposit(10_000e6, type(uint256).max);
        _setMark(vault, 10_000);
        _nextBlocks(vault.CORE_CREDIT_BLOCKS() + 1);
        _syncCore(vault);
        console2.log("outsider: shares worth after the mark returns (USDC, 6 dec)", _worth(vault, shares));

        uint256 before = usdc.balanceOf(mallory);
        vm.prank(mallory);
        uint256 id = vault.withdraw(shares, 0, markets);
        for (uint256 i = 0; i < 3; i++) {
            _nextBlocks(i == 0 ? 2 : vault.CORE_CREDIT_BLOCKS() + 1);
            _syncCore(vault);
            vm.prank(keeper);
            vault.processWithdrawal(id, markets);
        }
        got = usdc.balanceOf(mallory) - before;
        aliceLoss = _lossOf(vault, aliceShares, fairAlice);
        console2.log("outsider: deposited 10,000 at the mark 1% low, withdrew (USDC, 6 dec)", got);
        console2.log("alice: lost (USDC, 6 dec)", aliceLoss);
    }

    /// @dev A vault of 10,000 USDC (seed 1,000, alice 7,000, the second address 2,000) with a long of 280 HYPE =
    ///      7,000 USDC at 1x, bought by the leader's own order at the oracle price. At 1x the simulator's own account
    ///      value is balance - entry + size x mark, HyperCore's definition, so no precompile is answered by the test.
    function _vaultWithUnleveredLong() internal returns (OpenVault vault, uint256 aliceShares, uint256 secondShares) {
        vault = _vault(0, 0, 0);
        aliceShares = _deposit(vault, alice, 7000e6);
        secondShares = _deposit(vault, second, 2000e6);

        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.forcePerpLeverage(address(vault), HYPE_PERP, 1);
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, true, PX, 280e8, false, 3, 0);
        // Past the window in which a strict order would spoil the measurement of a closing cost.
        _nextBlocks(vault.CORE_CREDIT_BLOCKS() + 2);
        assertApproxEqRel(PrecompileLib.accountMarginSummary(0, address(vault)).ntlPos, 7000e6, 0.001e18);
    }

    /// @notice The PoC's run on the simulator's own account value (0.7 x NAV, no precompile answered by the test):
    ///         the 10% push now refuses the withdrawal. At the edge of the band (1%) the leaver could take at most
    ///         2,000 x 0.7 x 1% = 14 USDC (140 in the PoC); here the closing IOC fills at the oracle and the cost
    ///         settlement leaves the leaver with no more than that.
    function test_fixed_withdrawalOnSimulatorAccountValue() public {
        (OpenVault vault, uint256 aliceShares, uint256 secondShares) = _vaultWithUnleveredLong();
        uint32[] memory markets = _markets(vault);
        uint256 fairSecond = _worth(vault, secondShares);
        uint256 fairAlice = _worth(vault, aliceShares);

        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW * 110 / 100);
        vm.prank(second);
        vm.expectRevert(_markOff(11_000));
        vault.withdraw(secondShares, 0, markets);

        CoreSimulatorLib.setMarkPx(HYPE_PERP, _markRaw(10_000 + MARK_BAND_BPS));
        assertApproxEqRel(vault.sharePrice(), 1.007e18, 0.001e18);
        uint256 before = usdc.balanceOf(second);
        vm.prank(second);
        uint256 id = vault.withdraw(secondShares, 0, markets);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
        for (uint256 i = 0; i < 3; i++) {
            _nextBlocks(i == 0 ? 2 : vault.CORE_CREDIT_BLOCKS() + 1);
            vm.prank(keeper);
            vault.processWithdrawal(id, markets);
        }
        assertTrue(_paid(vault, id));
        uint256 got = usdc.balanceOf(second) - before;
        console2.log("second address put in 2,000, took out (USDC, 6 dec)", got);
        assertLe(got, fairSecond + 14e6 + 1e6, "at most f x L x X = 14 USDC over the fair worth");
        assertApproxEqAbs(got, fairSecond, 1e6, "the closing cost takes the 14 back");
        uint256 aliceNow = _worth(vault, aliceShares);
        assertLe(fairAlice > aliceNow ? fairAlice - aliceNow : 0, 14e6 * 7 / 8 + 1e6);
    }

    /// @notice Control (the PoC's boundary): if bids stand at the pushed mark, the vault's IOC sells the leaver's
    ///         part there and the holders who stay lose nothing. Run at the edge of the band, since a 10% push is now
    ///         refused.
    function test_control_bidsAtPushedMarkLeaveRemainingHoldersWhole() public {
        (OpenVault vault, uint256 aliceShares, uint256 secondShares) = _vaultWithUnleveredLong();
        uint32[] memory markets = _markets(vault);
        uint256 nav0 = uint256(vault.netAssets());
        uint256 fairSecond = _worth(vault, secondShares);
        uint256 fairAlice = _worth(vault, aliceShares);
        int64 size = _size(vault);

        CoreSimulatorLib.setMarkPx(HYPE_PERP, _markRaw(10_000 + MARK_BAND_BPS));
        uint256 before = usdc.balanceOf(second);
        vm.prank(second);
        uint256 id = vault.withdraw(secondShares, 0, markets);

        // The push holds while HyperCore runs the queued IOC: a fifth of the position is sold at 25.25.
        _nextBlocks(2);
        assertEq(_size(vault), size - size / 5, "a fifth of the position sold at the pushed mark");
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);

        for (uint256 i = 0; i < 2; i++) {
            vm.prank(keeper);
            vault.processWithdrawal(id, markets);
            _nextBlocks(vault.CORE_CREDIT_BLOCKS() + 1);
        }
        assertTrue(_paid(vault, id));
        uint256 got = usdc.balanceOf(second) - before;

        // The leaver is paid at 1.007, and the sale at 25.25 earned the same 14 USDC: the buyer paid it.
        assertApproxEqRel(got, fairSecond * 1007 / 1000, 0.001e18);
        assertApproxEqAbs(uint256(vault.netAssets()), nav0 - fairSecond, 1e6);
        assertApproxEqAbs(_worth(vault, aliceShares), fairAlice, 1e6);
    }
}
