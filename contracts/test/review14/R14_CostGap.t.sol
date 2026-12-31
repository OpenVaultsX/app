// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {TradingMode, VaultParams} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @notice Review 14, swing pricing, Strict mode: what the stayers lose when the closing cost is not the charge.
///         Leader 9,000 + Bob 10,000 + Alice 10,000, HYPE long at 25 with the margin in use at 5x; Alice leaves.
///         (R14-3) The round's close fills at the band edge: the charge covers it. (R14-4) The book moves past the band
///         in the landing block and the market stays down: nothing fills, the next round closes at the new price.
///         Before the fix Alice's claim, fixed at the old price, was senior to the stayers and Bob lost more than her
///         charge gave him; now she is paid the lesser of the fixed amount and her shares at the price when paid less
///         the same charge (`VaultMath.payout`), and bears the fall as a holder would.
contract R14_CostGapTest is VaultTestBase {
    OpenVault internal vault;
    uint64 internal constant PX0 = HYPE_ORACLE_RAW; // 25.0000

    function setUp() public override {
        super.setUp();
        VaultParams memory p = _params(TradingMode.Strict);
        p.performanceFeeBps = 0;
        vault = _createVault(p);
        _deposit(vault, leader, 9000e6);
        _deposit(vault, bob, 10_000e6);
        _deposit(vault, alice, 10_000e6);
        _setPx(PX0);
        _open(vault, HYPE_PERP, PX0, 26e8, 600e8, true);
        _nextBlocks(_creditBlocks() + 1);
        _useAllMargin(vault);
    }

    function _setPx(uint64 raw) internal {
        _mockOraclePx(HYPE_PERP, raw);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, raw);
    }

    function _szi() internal view returns (int64) {
        return PrecompileLib.position(address(vault), HYPE_PERP).szi;
    }

    function _value(address who) internal view returns (uint256) {
        int256 nav = vault.netAssets();
        return nav <= 0 ? 0 : vault.balanceOf(who) * uint256(nav) / vault.totalSupply();
    }

    /// R14-3 (measurement, restated for review 16): the round's IOC fills at the band edge (2% under the mark it was
    /// priced at). The realised cost of the fill is every holder's pro rata, the leaver's waiting shares included:
    /// Bob loses his share of it and no more.
    function test_R14_3_bandEdgeFillIsBorneProRata() public {
        uint256 bob0 = _value(bob);
        uint256 bobShares = vault.balanceOf(bob);
        uint256 supply0 = vault.totalSupply();
        int64 size0 = _szi();
        uint256 shares = vault.balanceOf(alice);
        vm.prank(alice);
        uint256 id = vault.withdraw(shares, 0, new uint32[](0));
        uint256 owed = vault.withdrawal(id).paidAssets;
        // The landing block's book is at the band edge: the IOC fills there.
        CoreSimulatorLib.setMarkPx(HYPE_PERP, PX0 * 9801 / 10_000);
        _nextBlocks(1);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, PX0);
        uint256 closed = uint256(uint64(size0 - _szi())) * PX0;
        assertGt(closed, 0, "filled");
        assertTrue(_processUntilPaid(vault, id, new uint32[](0), 6), "paid");
        uint256 bob1 = _value(bob);
        emit log_named_uint("Alice owed", owed);
        emit log_named_uint("notional closed (USDC)", closed);
        emit log_named_uint("Bob before", bob0);
        emit log_named_uint("Bob after", bob1);
        uint256 cost = closed * 2 / 100;
        emit log_named_uint("the fill's cost (2% of what closed)", cost);
        assertApproxEqRel(bob0 - bob1, cost * bobShares / supply0, 0.15e18, "Bob bears his share of the fill");
    }

    /// R14-4 regression: the book is 3% under the mark in the landing block (past the 2% band, no fill) and stays
    /// there. The next round closes at 24.25 and Alice is paid at the exit price of that call less the close fee: she
    /// bears the fall as a holder would, the stayers no more than had she stayed.
    function test_R14_4_fallingMarketDuringRoundsIsBorneByTheLeaver() public {
        uint256 bob0 = _value(bob);
        int64 size0 = _szi();
        uint256 shares = vault.balanceOf(alice);
        uint256 supply0 = vault.totalSupply();
        (, uint256 quote0) = vault.quotePrices();
        vm.prank(alice);
        uint256 id = vault.withdraw(shares, 0, new uint32[](0));
        uint256 atRequest = shares * quote0 / 1e30;
        uint64 px1 = PX0 * 97 / 100;
        _setPx(px1);
        _nextBlocks(1);
        assertEq(_szi(), size0, "nothing filled in the landing block");
        assertTrue(_processUntilPaid(vault, id, new uint32[](0), 10), "paid by a later round at 24.25");
        uint256 paid = vault.withdrawal(id).paidAssets;
        uint256 bob1 = _value(bob);
        uint256 fall = uint256(uint64(size0)) * PX0 * 3 / 100;
        uint256 bobShareOfFall = fall * vault.balanceOf(bob) / supply0;
        uint256 aliceShareOfFall = fall * shares / supply0;
        emit log_named_uint("Alice at the request's price", atRequest);
        emit log_named_uint("Alice paid (at the price when paid)", paid);
        emit log_named_uint("Alice's share of the 3% fall as a holder", aliceShareOfFall);
        emit log_named_uint("Bob's loss", bob0 - bob1);
        emit log_named_uint("Bob's loss had Alice stayed", bobShareOfFall);
        assertLt(paid, atRequest, "paid less than at the request: the fall is hers");
        assertApproxEqRel(atRequest - paid, aliceShareOfFall, 0.1e18, "her share of the fall as a holder");
        // (Plus his share of the round's taker fee at 24.25.)
        assertApproxEqRel(bob0 - bob1, bobShareOfFall, 1e16, "Bob loses what he would have had she stayed");
    }

    /// R14-4, the other side: the price rises between the request and the payment. Alice is paid at the price when
    /// paid: the rise is hers as a holder's, like the fall.
    function test_R14_4_risingMarketPaysThePriceWhenPaid() public {
        uint256 shares = vault.balanceOf(alice);
        (, uint256 quote0) = vault.quotePrices();
        vm.prank(alice);
        uint256 id = vault.withdraw(shares, 0, new uint32[](0));
        uint256 atRequest = shares * quote0 / 1e30;
        _setPx(PX0 * 103 / 100);
        _nextBlocks(1);
        assertTrue(_processUntilPaid(vault, id, new uint32[](0), 10), "paid");
        assertGt(vault.withdrawal(id).paidAssets, atRequest, "more than at the request: the rise is hers too");
    }
}

/// @notice (R14-5) Strict vault on 16 perps with the margin in use: a withdrawal worth about 15 USD makes the round
///         grow the slice of every market to the 10 USD exchange minimum. Before the fix that closed 160 USD for a
///         15 USD claim, repeatable by anyone with 15 USD of shares every credit window; now the slices grow only
///         until what the round's orders are estimated to free (each notional over its leverage) covers the
///         shortfall. Bob 10,000; 16 x 2,000 USD at 5x.
contract R14_GrowMinimumTest is VaultTestBase {
    OpenVault internal vault;
    uint32 internal constant N = 16;
    uint64 internal constant PX0 = HYPE_ORACLE_RAW;

    function setUp() public override {
        super.setUp();
        PrecompileLib.PerpAssetInfo memory info = PrecompileLib.PerpAssetInfo({
            coin: "TEST", marginTableId: 52, szDecimals: 2, maxLeverage: 10, onlyIsolated: false
        });
        VaultParams memory p = _params(TradingMode.Strict);
        p.performanceFeeBps = 0;
        p.markets = new uint32[](N);
        for (uint32 i = 0; i < N; i++) {
            if (i > 0) hyperCore.registerPerpAssetInfo(HYPE_PERP + i, info);
            p.markets[i] = HYPE_PERP + i;
        }
        vault = _createVault(p);
        _deposit(vault, bob, 10_000e6);
        _deposit(vault, alice, 1000e6);
        for (uint32 i = 0; i < N; i++) {
            // 80 units at 25 = 2,000 USD each; 16 x 2,000 = 32,000 notional on ~11,000 of margin at 5x.
            _open(vault, HYPE_PERP + i, PX0, 26e8, 80e8, true);
        }
        _nextBlocks(_creditBlocks() + 1);
        // The exposure cap (3x) leaves free margin at 5x; the leader's own trading would use it (as `_useAllMargin`
        // does with one market). Modelled here by setting the perp balance to the margin in use plus 5 USD.
        uint64 free = PrecompileLib.withdrawable(address(vault));
        int64 av = PrecompileLib.accountMarginSummary(0, address(vault)).accountValue;
        _setPerpBalance(vault, uint64(uint256(int256(av)) - free + 5e6));
        _nextBlocks(1);
    }

    function _notional() internal view returns (uint256 total) {
        for (uint32 i = 0; i < N; i++) {
            total += uint256(uint64(PrecompileLib.position(address(vault), HYPE_PERP + i).szi)) * PX0;
        }
    }

    /// R14-5 regression: the round's closes stop growing once their estimated freed margin covers the shortfall: at
    /// 5x a 10 USD close frees 2 USD, so a shortfall under 15 USD takes under 8 grown closes (80 USD of notional),
    /// not 16 (160 USD); the claim is still paid.
    function test_R14_5_grownClosesStopAtTheNeed() public {
        uint256 before = _notional();
        uint256 free = PrecompileLib.withdrawable(address(vault));
        emit log_named_uint("withdrawable before", free);
        vm.prank(alice);
        uint256 id = vault.withdraw(30e18, 0, new uint32[](0));
        uint256 owed = vault.queueNeed() + vault.withdrawal(id).paidAssets;
        uint256 shortfall = vault.queueNeed() > free ? vault.queueNeed() - free : 0;
        vm.prank(keeper);
        vault.processWithdrawal(id, new uint32[](0));
        vm.prank(keeper);
        vault.processWithdrawal(id, new uint32[](0));
        _nextBlocks(2);
        uint256 closed = before - _notional();
        emit log_named_uint("owed", owed);
        emit log_named_uint("shortfall", shortfall);
        emit log_named_uint("notional closed for it", closed);
        emit log_named_uint("free margin after", PrecompileLib.withdrawable(address(vault)));
        // At most the shortfall x the leverage, plus the one order that crossed the need.
        assertLe(closed, shortfall * 5 + 10e6, "the closed notional is bounded by the need");
        assertLt(closed, before * 2 / 1000, "a fraction of the 160 USD closed before");
        assertGe(closed, shortfall, "and not less than the shortfall itself");
        assertTrue(_processUntilPaid(vault, id, new uint32[](0), 6), "paid");
    }
}
