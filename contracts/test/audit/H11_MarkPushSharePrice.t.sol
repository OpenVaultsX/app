// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {IOpenVault} from "../../src/interfaces/IOpenVault.sol";
import {TradingMode, VaultParams, Withdrawal} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @title  H-11 (and M-3) regression: a pushed mark moves no value between those who trade shares and those who stay.
/// @notice Finding (commit 066aded): the share price follows the perp account value, which HyperCore computes at the
///         mark. On a thin market the mark can stand X away from the oracle; a holder with share f who withdraws
///         then (or an outsider who deposits on a low mark) moved f x L x X of the NAV from the holders who stay.
///         The PoC built 5 x NAV, pushed the mark 10% up, and a second address of the leader took 7,495 USDC out for
///         5,000 in.
///
///         First fix (December 2026): deposits and withdrawals refused while a held perp's mark was more than 1% from
///         its oracle (`MARK_BAND_BPS`), with f x L x X <= 3% let through inside the band.
///
///         Current fix (owner decision 2026-12-25, docs/design/NO_LIST_CAPS.md): no pause. Each side is priced at the
///         worse price for the person entering or leaving (`CoreValuation.markSkew`): a deposit values held longs at
///         max(mark, oracle) and shorts at min(mark, oracle), a withdrawal longs at min and shorts at max. These tests
///         push the mark up and down, 1% and 10%, under a long and a short of about 3 x NAV, and assert that the
///         depositor's shares are worth no more than they paid, the leaver is owed no more than the fair (oracle)
///         worth of their shares, and the holders who stay keep at least their fair worth. The exposure cap
///         (`maxExposureBps`, 3 x NAV here) is kept from H-12.
/// @dev    HyperCore behaviour assumed (HyperCore docs, as in the PoC): account value (0x80F) = balance + unrealised PnL
///         at the mark; withdrawable (0x803) = account value - max(initial margin, 10% of notional). The simulator
///         divides PnL by the leverage and values shorts with the wrong sign, so 0x80F and 0x803 are answered by the
///         test from the simulator's balance, position and mark (`_syncCore`). A perp order fills in full at the mark
///         when its limit crosses it.
contract H11MarkPushSharePriceTest is VaultTestBase {
    uint64 internal constant PX = 25e8;
    /// @dev Leverage HyperCore margins the position at: the simulator's HYPE perp allows 10x.
    uint256 internal constant CORE_LEVERAGE = 10;
    uint256 internal constant SCALE = 1e30;
    /// @dev The vaults' `maxExposureBps` (VaultTestBase default).
    uint256 internal constant MAX_EXPOSURE_BPS = 30_000;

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

    /// @dev Size (1e8 units, whole 0.01 HYPE) of an order worth `bps` of the NAV at 25 USD.
    function _sizeOf(OpenVault vault, uint256 bps) internal view returns (uint64) {
        return uint64(uint256(vault.netAssets()) * bps / 10_000 * 4 / 1e6 * 1e6);
    }

    /// @dev The leader builds a long (or a short) with `orders` orders of 99% of the NAV each, one block apart, at the
    ///      oracle price: L = 0.99 x `orders`, at most 2.97 under the 3 x NAV cap.
    function _build(OpenVault vault, uint256 orders, bool long) internal {
        _priceAtOracle(vault);
        for (uint256 i = 0; i < orders; i++) {
            uint64 sz = _sizeOf(vault, 9900);
            vm.prank(leader);
            vault.placeOrder(HYPE_PERP, long, PX, sz, false, 3, 0);
            _nextBlocks(1);
            _syncCore(vault);
        }
        _nextBlocks(_creditBlocks() + 1);
        _syncCore(vault);
    }

    /// @dev Answers 0x80F and 0x803 for the vault by HyperCore's documented rules, from the simulator's own balance,
    ///      position and mark, for a long or a short.
    function _syncCore(OpenVault vault) internal returns (PrecompileLib.AccountMarginSummary memory s) {
        uint64 balance = hyperCore.readPerpBalance(address(vault), 0);
        PrecompileLib.Position memory pos = PrecompileLib.position(address(vault), HYPE_PERP);
        int256 szi = pos.szi;
        uint256 mark = PrecompileLib.markPx(HYPE_PERP);
        uint256 notional = uint256(szi < 0 ? -szi : szi) * mark;
        int256 pnl = szi >= 0
            ? int256(notional) - int256(uint256(pos.entryNtl))
            : int256(uint256(pos.entryNtl)) - int256(notional);
        s.accountValue = int64(int256(uint256(balance)) + pnl);
        s.marginUsed = uint64(notional / CORE_LEVERAGE);
        s.ntlPos = uint64(notional);
        s.rawUsd = int64(int256(s.accountValue) - szi * int256(mark));
        vm.mockCall(
            HLConstants.ACCOUNT_MARGIN_SUMMARY_PRECOMPILE_ADDRESS, abi.encode(uint32(0), address(vault)), abi.encode(s)
        );
        uint256 required = Math.max(notional / CORE_LEVERAGE, notional / 10);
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

    function _worth(OpenVault vault, uint256 shares) internal view returns (uint256) {
        return Math.mulDiv(shares, vault.sharePrice(), SCALE);
    }

    function _size(OpenVault vault) internal view returns (int64) {
        return PrecompileLib.position(address(vault), HYPE_PERP).szi;
    }

    function _leverageBps(OpenVault vault) internal view returns (uint256) {
        return PrecompileLib.accountMarginSummary(0, address(vault)).ntlPos * 10_000 / uint256(vault.netAssets());
    }

    /// @dev The pushes every test runs: the mark 1% and 10% above and below the oracle.
    function _pushes() internal pure returns (uint256[4] memory) {
        return [uint256(10_100), 11_000, 9900, 9000];
    }

    /*//////////////////////////////////////////////////////////////
                         Exposure cap (from H-12)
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
        _nextBlocks(_creditBlocks() + 1);
        _syncCore(vault);
        assertApproxEqAbs(_leverageBps(vault), 20_000, 10, "2 x NAV: the third to fifth orders were refused");
    }

    /// @notice The exposure cap counts opening orders sent this block (and those not yet in the positions), so ten
    ///         NAV-sized orders in one block stop at the fourth and L stays at most 3.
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
        _nextBlocks(_creditBlocks() + 1);
        _syncCore(vault);
        // The fills' fees lower the NAV a little after the check.
        assertLe(_leverageBps(vault), MAX_EXPOSURE_BPS + 50, "at most 3 x NAV");
    }

    /*//////////////////////////////////////////////////////////////
                    Pushed mark: deposits and withdrawals
    //////////////////////////////////////////////////////////////*/

    /// @notice An outsider deposits 10,000 while the mark stands 1% or 10% above or below the oracle, under a long and
    ///         under a short of 2.97 x NAV. The deposit is priced at the higher of mark and oracle for the long (the
    ///         lower for the short): once the mark is back, her shares are worth no more than she paid and Alice keeps
    ///         her fair worth. In the PoC a 10% low mark under a 5x long gave the outsider +1,470.
    function test_fixed_depositAtPushedMarkGainsNothing() public {
        uint256[4] memory pushes = _pushes();
        for (uint256 side = 0; side < 2; side++) {
            for (uint256 i = 0; i < pushes.length; i++) {
                _depositAtPush(side == 0, pushes[i]);
            }
        }
    }

    function _depositAtPush(bool long, uint256 markBps) internal {
        OpenVault vault = _vault(0, 0, 0);
        uint256 aliceShares = _deposit(vault, alice, 10_000e6);
        _build(vault, 3, long);
        assertApproxEqAbs(_leverageBps(vault), 29_700, 10);
        uint256 fairPrice = vault.sharePrice();
        uint256 fairAlice = _worth(vault, aliceShares);

        _setMark(vault, markBps);
        (uint256 depositPrice,) = vault.quotePrices();
        assertGe(depositPrice, fairPrice, "a deposit is never priced below the fair (oracle) price");
        // The push that would have made shares cheap (a low mark under a long, a high one under a short) leaves the
        // deposit at the fair price; the other one makes the depositor pay the mark.
        bool cheapSide = long == (markBps < 10_000);
        if (cheapSide) assertApproxEqAbs(depositPrice, fairPrice, 1e6, "the cheap side is priced at the oracle");
        else assertGt(depositPrice, fairPrice, "the dear side is priced at the mark");

        vm.prank(mallory);
        uint256 shares = vault.deposit(10_000e6, type(uint256).max);
        _setMark(vault, 10_000);
        assertLe(_worth(vault, shares), 10_000e6, "the depositor gains nothing from the push");
        assertGe(_worth(vault, aliceShares) + 2, fairAlice, "the holder loses nothing to it");
    }

    /// @notice The second address withdraws 2,000 of 10,000 while the mark stands 1% or 10% above or below the oracle,
    ///         under a long and under a short of 2.97 x NAV. The withdrawal is priced at the lower of mark and oracle
    ///         for the long (the higher for the short): it is owed no more than its shares' fair worth, and the holders
    ///         who stay keep theirs from the request on. In the PoC a 10% high mark under a 5x long took 7,495 for
    ///         5,000.
    function test_fixed_withdrawalAtPushedMarkGainsNothing() public {
        uint256[4] memory pushes = _pushes();
        for (uint256 side = 0; side < 2; side++) {
            for (uint256 i = 0; i < pushes.length; i++) {
                _withdrawAtPush(side == 0, pushes[i]);
            }
        }
    }

    function _withdrawAtPush(bool long, uint256 markBps) internal {
        OpenVault vault = _vault(0, 0, 0);
        _deposit(vault, alice, 7000e6);
        uint256 secondShares = _deposit(vault, second, 2000e6);
        _build(vault, 3, long);
        uint256 fairPrice = vault.sharePrice();
        uint256 fairSecond = _worth(vault, secondShares);
        uint256 fairStayers = uint256(vault.netAssets()) - fairSecond;

        _setMark(vault, markBps);
        (, uint256 withdrawalPrice) = vault.quotePrices();
        assertLe(withdrawalPrice, fairPrice, "a withdrawal is never priced above the fair (oracle) price");
        bool richSide = long == (markBps > 10_000);
        if (richSide) assertApproxEqAbs(withdrawalPrice, fairPrice, 1e6, "the rich side is priced at the oracle");
        else assertLt(withdrawalPrice, fairPrice, "the poor side is priced at the mark");

        uint32[] memory markets = _markets(vault);
        vm.prank(second);
        uint256 id = vault.withdraw(secondShares, 0, markets);
        Withdrawal memory w = vault.withdrawal(id);
        assertLe(w.paidAssets, Math.mulDiv(w.shares, withdrawalPrice, SCALE), "paid under the quote");
        assertLe(Math.mulDiv(w.shares, withdrawalPrice, SCALE), fairSecond, "owed no more than the fair worth");
        // What it is owed (and the worst case held back for its closes) is out of the NAV from the request on.
        _setMark(vault, 10_000);
        assertGe(uint256(vault.netAssets()) + 2, fairStayers, "the holders who stay keep their fair worth");
    }

    /// @notice The quote the site uses for `maxPrice` and `minAssets` is what the calls use, and it is the share price
    ///         with held perps at the worse side: a 10% high mark under a 2.97 x long puts the deposit price at the
    ///         mark (about 1.297) and the withdrawal price at the oracle (1.0); `sharePrice` stays at the mark.
    function test_fixed_quotePricesFollowTheWorseSide() public {
        OpenVault vault = _vault(0, 0, 0);
        _deposit(vault, alice, 10_000e6);
        _build(vault, 3, true);
        uint256 fair = vault.sharePrice();
        _setMark(vault, 11_000);
        (uint256 depositPrice, uint256 withdrawalPrice) = vault.quotePrices();
        assertApproxEqRel(vault.sharePrice(), fair * 1297 / 1000, 0.002e18, "share price at the mark");
        assertEq(depositPrice, vault.sharePrice(), "deposit at the mark (above the oracle) for a long");
        assertApproxEqAbs(withdrawalPrice, fair, 1e6, "withdrawal at the oracle");
        vm.prank(mallory);
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.Slippage.selector, depositPrice - 1, depositPrice));
        vault.deposit(1000e6, depositPrice - 1);
        vm.prank(mallory);
        vault.deposit(1000e6, depositPrice);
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
        _nextBlocks(_creditBlocks() + 2);
        assertApproxEqRel(PrecompileLib.accountMarginSummary(0, address(vault)).ntlPos, 7000e6, 0.001e18);
    }

    /// @notice The PoC's run on the simulator's own account value (0.7 x NAV, no precompile answered by the test): with
    ///         the mark 10% up the share price reads 1.07, but the withdrawal is priced at the oracle and, once its
    ///         closes and closing cost are settled, the second address leaves with its fair worth (140 in the PoC).
    function test_fixed_withdrawalOnSimulatorAccountValue() public {
        (OpenVault vault, uint256 aliceShares, uint256 secondShares) = _vaultWithUnleveredLong();
        uint32[] memory markets = _markets(vault);
        uint256 fairSecond = _worth(vault, secondShares);
        uint256 fairAlice = _worth(vault, aliceShares);

        CoreSimulatorLib.setMarkPx(HYPE_PERP, _markRaw(11_000));
        assertApproxEqRel(vault.sharePrice(), 1.07e18, 0.001e18);
        uint256 before = usdc.balanceOf(second);
        vm.prank(second);
        uint256 id = vault.withdraw(secondShares, 0, markets);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
        for (uint256 i = 0; i < 3; i++) {
            _nextBlocks(i == 0 ? 2 : _creditBlocks() + 1);
            vm.prank(keeper);
            vault.processWithdrawal(id, new uint32[](0));
        }
        assertTrue(_paid(vault, id));
        uint256 got = usdc.balanceOf(second) - before;
        emit log_named_uint("second address received (USDC, 6 dec)", got);
        assertLe(got, fairSecond + 1e6, "no more than the fair worth");
        assertGe(_worth(vault, aliceShares) + 1e6, fairAlice, "alice loses nothing");
    }

    /// @notice Control (the PoC's boundary): if bids stand at the pushed mark, the vault's IOC sells the leaver's
    ///         part there. The leaver is still paid at the oracle (the lower side for a long), so what the sale earned
    ///         above it stays with the holders who stay. (Under the band rule the leaver was paid at 1.007.)
    function test_control_bidsAtPushedMarkLeaveRemainingHoldersWhole() public {
        (OpenVault vault, uint256 aliceShares, uint256 secondShares) = _vaultWithUnleveredLong();
        // HyperCore shows no free margin for the request's block, so the queue is short and a closing round goes
        // out for it (the real figure is read again once the round has landed).
        vm.mockCall(HLConstants.WITHDRAWABLE_PRECOMPILE_ADDRESS, abi.encode(address(vault)), abi.encode(uint64(0)));
        uint32[] memory markets = _markets(vault);
        uint256 nav0 = uint256(vault.netAssets());
        uint256 fairSecond = _worth(vault, secondShares);
        uint256 fairAlice = _worth(vault, aliceShares);
        int64 size = _size(vault);

        CoreSimulatorLib.setMarkPx(HYPE_PERP, _markRaw(10_100));
        uint256 before = usdc.balanceOf(second);
        vm.prank(second);
        uint256 id = vault.withdraw(secondShares, 0, markets);

        // The push holds while HyperCore runs the queued IOC: part of the position (at most a fifth, the leaver's
        // share) is sold at 25.25.
        _nextBlocks(2);
        vm.clearMockedCalls();
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        assertLt(_size(vault), size, "part of the position sold at the pushed mark");
        assertGe(_size(vault), size - size / 5 - 1, "no more than the leaver's share");
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);

        // Once the close has landed (the credit window) the next call resolves the withdrawal and pays it.
        for (uint256 i = 0; i < 3; i++) {
            _nextBlocks(_creditBlocks() + 1);
            vm.prank(keeper);
            vault.processWithdrawal(id, new uint32[](0));
        }
        assertTrue(_paid(vault, id));
        uint256 got = usdc.balanceOf(second) - before;

        // The leaver is paid at the oracle less the fixed closing charge (2% band + 5 bps taker + the vault's close
        // fee, none here, on the fifth closed); the sale at 25.25 earned 14 USDC more, and the charge, both of which
        // the stayers keep (less the exchange's fee on the sale). (The slice is priced at the close's reference, the
        // higher of mark and oracle: the pushed mark.)
        uint256 charge = uint256(uint64(size)) / 5 * _markRaw(10_100) * (CLOSE_BPS + 5 + vault.closeFeeBps()) / 10_000;
        assertApproxEqRel(got + charge, fairSecond, 0.003e18, "paid at the fair price less the charge, when paid");
        assertApproxEqAbs(
            uint256(vault.netAssets()), nav0 - fairSecond + 14e6 + charge, 5e6, "the sale's 14 and the charge stay"
        );
        assertGe(_worth(vault, aliceShares), fairAlice, "alice keeps at least her worth");
    }
}
