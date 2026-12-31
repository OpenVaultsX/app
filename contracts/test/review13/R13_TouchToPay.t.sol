// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {TradingMode, VaultParams, Withdrawal} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @notice Review 13, R13-1 (the other leg) and R13-2: the leaver's IOC does NOT fill (the book dipped under her
///         band for the second it ran), the position stays. Two readings exist for her slice and the leader picks one
///         after seeing the price:
///         - untouched: the fall since the send is zero, the slice is cancelled, her shares come back;
///         - touched: the band alone decides. The band check is one-sided (a sell's reference may rise without
///           limit), so after a recovery ABOVE her reference the whole slice reads as filled: she is paid at the old
///           price and charged, the vault keeps the position and its gain. The leader touches exactly then.
///         R13-2 (held): when the price at the read is inside the band and under the reference, paying her at the
///         reference costs the stayers at most band x slice, which her charge (band + fees on the slice) already
///         covers: the stayers end at or above the honest outcome. The documented bound holds for that case.
///         Setup as R13_HindsightTouch: 600 HYPE long at 25 at 1x, three equal holders, Alice leaves at 10 bps.
contract R13_TouchToPayTest is VaultTestBase {
    OpenVault internal vault;
    uint64 internal constant PX0 = HYPE_ORACLE_RAW;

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
        CoreSimulatorLib.forcePerpLeverage(address(vault), HYPE_PERP, 1);
        _nextBlocks(_creditBlocks() + 1);
        assertEq(_szi(), 60_000, "600 HYPE long");
    }

    function _szi() internal view returns (int64) {
        return PrecompileLib.position(address(vault), HYPE_PERP).szi;
    }

    function _setPx(uint64 raw) internal {
        _mockOraclePx(HYPE_PERP, raw);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, raw);
    }

    function _value(address who) internal view returns (uint256) {
        int256 nav = vault.netAssets();
        return nav <= 0 ? 0 : vault.balanceOf(who) * uint256(nav) / vault.totalSupply();
    }

    function _touch(uint64 rawPx) internal {
        uint64 limit = uint64(rawPx) * 1e4 * 1009 / 1000 / 1e5 * 1e5;
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, false, limit, 1e6, true, 2, 0);
    }

    /// Alice's IOC (limit 24.975) runs while the mark is 24.90: nothing fills. Then the market recovers to 25.375.
    function _unfilledThenRecover(uint64 recoverTo) internal returns (uint256 id, Withdrawal memory w) {
        uint256 aliceShares = vault.balanceOf(alice);
        vm.prank(alice);
        id = vault.withdraw(aliceShares, 0, 10, new uint32[](0));
        w = vault.withdrawal(id);
        _setPx(PX0 * 996 / 1000);
        _nextBlocks(1);
        assertEq(_szi(), 60_000, "her IOC did not fill");
        _setPx(recoverTo);
    }

    /// Control: untouched, the fall is zero, cancelled, her shares back and worth more (the position gained 1.5%).
    function test_R13_1b_control_unfilled_priceUp_untouched_cancelled() public {
        uint256 shares = vault.balanceOf(alice);
        (uint256 id,) = _unfilledThenRecover(PX0 * 1015 / 1000);
        _nextBlocks(_creditBlocks() + 1);
        vm.prank(keeper);
        vault.processWithdrawal(id);
        assertTrue(vault.withdrawal(id).resolved && vault.withdrawal(id).assets == 0, "cancelled: nothing filled");
        assertEq(vault.balanceOf(alice), shares, "shares back");
        emit log_named_uint("alice: value of shares back", _value(alice));
    }

    /// Attack: the same unfilled IOC and the same recovery; the leader touches at the last block. The band check is
    /// one-sided, so 25.375 is "in band" of 25: the slice reads as filled in full. Alice is paid 25 less her charge
    /// for 200 HYPE the vault never sold; the 600 HYPE and their gain stay with the stayers.
    function test_R13_1b_unfilled_priceUp_leaderTouches_leaverPaidAtTheOldPrice_stayersKeepTheGain() public {
        uint256 nav0 = uint256(vault.netAssets());
        (uint256 id, Withdrawal memory w) = _unfilledThenRecover(PX0 * 1015 / 1000);
        _nextBlocks(_creditBlocks() - 1);
        _touch(PX0 * 1015 / 1000);
        _nextBlocks(2);
        assertEq(_szi(), 60_000, "still 600 HYPE: nothing was sold");
        vm.prank(keeper);
        vault.processWithdrawal(id);
        Withdrawal memory r = vault.withdrawal(id);
        assertTrue(r.resolved);
        assertEq(r.assets, w.assets, "read as filled in full: paid at 25, charged");
        // With the cancel (control) she would hold a third of a vault worth nav0 + 600 x 0.375.
        uint256 aliceCancelled = (nav0 + 600 * 375_000) / 3;
        emit log_named_uint("alice: paid (touched)                 ", r.assets);
        emit log_named_uint("alice: shares' worth had it cancelled ", aliceCancelled);
        emit log_named_uint("alice: loss                           ", aliceCancelled - r.assets);
        emit log_named_uint("bob: value after the touch            ", _value(bob));
        emit log_named_uint("bob: value had it cancelled           ", aliceCancelled);
        assertGt(aliceCancelled, r.assets, "Alice loses the gain on her third and pays the charge");
        // f x position x rise + charge = 200 x 0.375 + 12.5 = 87.5 USDC, to the stayers.
        assertApproxEqAbs(aliceCancelled - r.assets, 87.5e6, 1e6);
    }

    /// Held (R13-2): Alice leaves with a 50 bps band; her IOC runs while the mark is 1% down and does not fill; the
    /// price settles 0.4% under her reference (inside the band). The leader touches: she is paid at 25 for a slice
    /// worth 24.90 that the vault still holds. Against the honest fill (her 200 sold at 25) the stayers lose
    /// 200 x 0.10 = 20 USDC at the read: her charge does not offset it (she pays it in both outcomes), but the loss
    /// is under band x slice (50 bps x 5,000 = 25), the documented bound. A leaver cannot profit from this leg: the
    /// most she gains against a cancel is band x slice, and her charge is band + fees on the slice.
    function test_R13_2_held_unfilled_priceDownInBand_touched_stayersLossBoundedByBandTimesSlice() public {
        uint256 nav0 = uint256(vault.netAssets());
        uint256 aliceShares = vault.balanceOf(alice);
        vm.prank(alice);
        uint256 id = vault.withdraw(aliceShares, 0, 50, new uint32[](0));
        Withdrawal memory w = vault.withdrawal(id);
        _setPx(PX0 * 990 / 1000); // 24.75: under her 50 bps limit of 24.875, nothing fills
        _nextBlocks(1);
        assertEq(_szi(), 60_000, "her IOC did not fill");
        uint64 px = PX0 * 996 / 1000; // 24.90: in band
        _setPx(px);
        _nextBlocks(_creditBlocks() - 1);
        _touch(px);
        _nextBlocks(2);
        vm.prank(keeper);
        vault.processWithdrawal(id);
        assertEq(vault.withdrawal(id).assets, w.assets, "paid in full by the band");
        // Honest outcome (her 200 sold at 25, paid the same): stayers hold (nav0 - paid - 400 x 0.10) between two.
        uint256 bobHonest = (nav0 - w.assets - 400 * 100_000) / 2;
        uint256 bobNow = _value(bob);
        emit log_named_uint("bob: honest value          ", bobHonest);
        emit log_named_uint("bob: value, paid by the band", bobNow);
        uint256 stayersLoss = (bobHonest - bobNow) * 2;
        emit log_named_uint("stayers: loss against the honest fill", stayersLoss);
        assertGt(stayersLoss, 0, "the stayers do lose the in-band gap");
        assertLe(stayersLoss, 5000e6 * 50 / 10_000, "bounded by band x slice (25 USDC)");
        emit log_named_uint("alice: paid                ", w.assets);
    }
}
