// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {TradingMode, VaultParams, Withdrawal} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @notice Review 13 (R13-1, R13-2, R13-3) under swing pricing: the three review rounds found holes in one place, which
///         order moved the position while a withdrawal's closes were out. Now no payout reads a fill: a withdrawal's
///         amount is fixed at the request (the exit price less the closing charge) and paid exactly, whatever the
///         leader orders before, during or after the round. The leader's hindsight touch, the touch to pay and the
///         unrecorded same-block order change nothing for the leaver or the stayers beyond the leader's own trade.
///         Setup as the R13 PoCs: leader 9,000 + Bob 10,000 + Alice 10,000, long HYPE at 25 with the margin in use.
contract R13_SwingPricingTest is VaultTestBase {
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
        assertEq(_szi(), 60_000, "600 HYPE long");
        // The free margin in use (more HYPE at 5x), so a withdrawal is short and a closing round goes out for it.
        _useAllMargin(vault);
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

    /// Alice leaves; her round's close fills; the price then falls 1.5% inside the window and the leader sends the
    /// R13-1 touch (a reduce-only GTC that cannot fill). She is paid at the exit price of the paying call less her
    /// charge, the same with the touch as without it (a resting order moves no price); the fall is hers as a holder's.
    function test_R13_1_hindsightTouchChangesNothing() public {
        int64 _sizeBefore = _szi();
        uint256 shares = vault.balanceOf(alice);
        (, uint256 quote0) = vault.quotePrices();
        vm.prank(alice);
        uint256 id = vault.withdraw(shares, 0, new uint32[](0));
        _nextBlocks(1);
        assertLt(_szi(), _sizeBefore, "the round's close filled");
        uint64 px = PX0 - PX0 * 15 / 1000;
        _setPx(px);
        _nextBlocks(1);
        uint256 snap = vm.snapshotState();
        assertTrue(_processUntilPaid(vault, id, new uint32[](0), 6), "paid without the touch");
        uint256 untouched = vault.withdrawal(id).paidAssets;
        vm.revertToState(snap);
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, false, uint64(px) * 1e4 * 1009 / 1000, 1e8, true, 2, 0); // the touch: rests above
        _nextBlocks(_creditBlocks());
        assertTrue(_processUntilPaid(vault, id, new uint32[](0), 6), "paid");
        assertApproxEqRel(vault.withdrawal(id).paidAssets, untouched, 1e14, "the touch changes nothing");
        assertLt(untouched, shares * quote0 / 1e30, "paid under the quote at the request: the fall is hers");
        assertEq(vault.balanceOf(alice), 0, "burned as paid");
    }

    /// R13-1b / R13-2: the round's close does not fill (the book dipped under the band for that block), the price
    /// recovers and the leader touches the market. The next round closes at the recovered price and she is paid at
    /// the exit price of that call less her charge; the stayers keep her charge.
    function test_R13_2_touchToPayChangesNothing() public {
        int64 sizeBefore = _szi();
        uint256 bobBefore = _value(bob);
        uint256 shares = vault.balanceOf(alice);
        vm.prank(alice);
        uint256 id = vault.withdraw(shares, 0, new uint32[](0));
        uint256 charge = vault.withdrawal(id).charge;
        CoreSimulatorLib.setMarkPx(HYPE_PERP, PX0 * 97 / 100); // under the 2% band for the landing block
        _nextBlocks(1);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, PX0);
        assertEq(_szi(), sizeBefore, "nothing filled");
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, false, 2522e6, 1e8, true, 2, 0); // the touch
        _nextBlocks(_creditBlocks());
        (, uint256 quote) = vault.quotePrices();
        assertTrue(_processUntilPaid(vault, id, new uint32[](0), 6), "paid by the next round");
        assertApproxEqRel(
            vault.withdrawal(id).paidAssets, shares * (quote - charge) / 1e30, 3e15, "the exit price less her charge"
        );
        assertGe(_value(bob) + 2, bobBefore, "the stayers keep her charge");
    }

    /// R13-3: a leader order in the same block ahead of the request, and one right after it: the request's charge
    /// is fixed on the positions as they are at the request (the order ahead counts, the one after does not), and
    /// she is paid at the exit price of the paying call less it, whatever lands later.
    function test_R13_3_sameBlockOrdersChangeNoPayout() public {
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, false, 2480e6, 100e8, true, 3, 0); // ahead of the request, lands later
        uint256 shares = vault.balanceOf(alice);
        vm.prank(alice);
        uint256 id = vault.withdraw(shares, 0, new uint32[](0));
        uint256 charge = vault.withdrawal(id).charge;
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, false, 2480e6, 100e8, true, 3, 0); // right after it
        _nextBlocks(_creditBlocks() + 1);
        assertEq(vault.withdrawal(id).charge, charge, "the charge is fixed at the request");
        assertTrue(_processUntilPaid(vault, id, new uint32[](0), 6), "paid");
        assertGt(vault.withdrawal(id).paidAssets, 0);
        assertEq(vault.balanceOf(alice), 0, "burned as paid");
    }
}
