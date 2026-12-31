// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {TradingMode, VaultParams, Withdrawal} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @notice Review 13, R13-1: a leader order on a market marks the open round's slice LEADER_TOUCHED, and a touched
///         slice resolves from the band alone. The mark is written at `placeOrder` time, on HyperEVM, and the
///         resolution reads the band only at the first `processWithdrawal`/`withdraw` after the credit window. So the
///         leader may wait, watch the price for the whole window (and beyond, until someone resolves), and decide
///         AFTER the fact whether a leaver's honest fill is paid or cancelled:
///         - the price fell more than the leaver's band: one free reduce-only GTC that cannot fill (no trading fee,
///           no size, nothing changes on HyperCore) flips the resolution to "out of band": the leaver's shares are
///           minted back, uncharged, while the vault keeps the USDC of the sale at the old price;
///         - otherwise: no touch, the leaver is paid as quoted.
///         Setup: leader 10,000 + Bob 10,000 + Alice 10,000; 600 HYPE long at 25 (15,000 USD) at 1x (the simulator
///         counts unrealised PnL divided by the leverage, so 1x keeps the numbers honest). Alice leaves with a 10 bps
///         band. Her IOC fills at 25 in the next block (the vault sells 200 HYPE). The price then falls 1.5% inside
///         the window.
contract R13_HindsightTouchTest is VaultTestBase {
    OpenVault internal vault;
    uint64 internal constant PX0 = HYPE_ORACLE_RAW; // 25.0000
    /// @dev 1.5% of 25 USD, 6 decimals.
    uint256 internal constant FALL = 375_000;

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

    /// The touch: a reduce-only GTC sell 0.9% over the price (inside the 1% band, so accepted; above the market, so
    /// nothing fills; not an IOC, so no trading fee; reduce-only, so no cloid, no exposure, no QueueOwed gate).
    function _touch(uint64 rawPx) internal {
        uint64 limit = uint64(rawPx) * 1e4 * 1009 / 1000 / 1e5 * 1e5;
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, false, limit, 1e6, true, 2, 0);
    }

    /// Control: Alice's IOC fills, the price falls 1.5% inside the window, nobody touches: paid as quoted (R12-3).
    function test_R13_1_control_noTouch_honestFillPaidAsQuoted() public {
        uint256 shares = vault.balanceOf(alice);
        vm.prank(alice);
        uint256 id = vault.withdraw(shares, 0, 10, new uint32[](0));
        Withdrawal memory w = vault.withdrawal(id);
        _nextBlocks(1);
        assertApproxEqAbs(uint256(uint64(_szi())), 40_000, 2, "her 200 HYPE sold at 25");
        _setPx(PX0 * 985 / 1000);
        _nextBlocks(_creditBlocks() + 1);
        vm.prank(keeper);
        vault.processWithdrawal(id);
        assertTrue(vault.withdrawal(id).resolved);
        assertEq(vault.withdrawal(id).assets, w.assets, "paid as quoted");
        emit log_named_uint("alice paid (USDC, 6 dec)", w.assets);
    }

    /// The attack: the same fill and the same fall; at the last block of the window the leader, seeing the price
    /// 1.5% under Alice's reference and her band at 10 bps, sends the free touch. Her honest fill is read by the
    /// band: out of band, cancelled, her shares back uncharged. The vault keeps the 5,000 USDC it sold her 200 HYPE
    /// for at 25; she now holds a third of a vault that is worth less. The gap goes to the stayers (the leader among
    /// them), and she has not left.
    function test_R13_1_leaderTouchesAfterTheFall_honestFillCancelled_leaverPaysTheStayers() public {
        uint256 shares = vault.balanceOf(alice);
        uint256 nav0 = uint256(vault.netAssets());
        vm.prank(alice);
        uint256 id = vault.withdraw(shares, 0, 10, new uint32[](0));
        Withdrawal memory w = vault.withdrawal(id);
        _nextBlocks(1);
        assertApproxEqAbs(uint256(uint64(_szi())), 40_000, 2, "her 200 HYPE sold at 25: an honest fill");
        uint64 px = PX0 * 985 / 1000;
        _setPx(px);
        _nextBlocks(_creditBlocks() - 1);
        // Last block of the window: the leader has seen the whole move and decides now.
        uint256 leaderSharesBefore = vault.balanceOf(leader);
        _touch(px);
        assertEq(vault.balanceOf(leader), leaderSharesBefore, "the touch cost the leader no fee");
        _nextBlocks(2);
        assertApproxEqAbs(uint256(uint64(_szi())), 40_000, 2, "the touch changed nothing on HyperCore");
        vm.prank(keeper);
        vault.processWithdrawal(id);
        Withdrawal memory r = vault.withdrawal(id);
        assertTrue(r.resolved, "resolved");
        assertEq(r.assets, 0, "cancelled: read by the band, out of band");
        assertEq(vault.balanceOf(alice), shares, "all her shares minted back");

        // Numbers at the same price (24.625): what she would hold in cash against what her shares are worth now.
        uint256 aliceNow = _value(alice);
        uint256 honest = w.assets;
        // Stayers at the same price with the honest payment: the vault paid Alice `honest`, sold her 200 HYPE at 25,
        // and the 400 HYPE left fell 0.375 each (150 USDC); Bob holds half of that. Here he holds a third of a vault
        // that sold 200 HYPE at 25 before the fall and still has Alice in it.
        uint256 bobHonest = (nav0 - honest - 400 * FALL) / 2;
        uint256 bobNow = _value(bob);
        emit log_named_uint("alice: honest payout (control)     ", honest);
        emit log_named_uint("alice: value of shares after cancel", aliceNow);
        emit log_named_uint("alice: loss                        ", honest - aliceNow);
        emit log_named_uint("bob: value with the honest payment ", bobHonest);
        emit log_named_uint("bob: value after the touch         ", bobNow);
        emit log_named_uint("bob: gain                          ", bobNow - bobHonest);
        emit log_named_uint("leader: gain                       ", _value(leader) - bobHonest);
        assertGt(bobNow, bobHonest, "Bob gains from the cancel");
        assertGt(honest, aliceNow, "Alice loses against being paid");
        // The transfer: f(1-f) x position x fall - charge = (2/9) x 600 x 0.375 - 12.5 = 37.5 USDC, split between
        // the stayers; Alice loses it and is still in the vault.
        assertApproxEqAbs(honest - aliceNow, 37.5e6, 1e6, "about 37.5 USDC moved from Alice to the stayers");
    }

    /// Repeated: in a falling market every round Alice sends fills and is cancelled by a late touch; she never
    /// leaves, each cancel moves value to the stayers, and the vault sells a third of what is left each time at the
    /// price of the moment, so her payout is denied while the market she wanted out of keeps falling.
    function test_R13_1_repeated_leaverCannotExitWhileTheMarketFalls() public {
        uint256 shares = vault.balanceOf(alice);
        uint64 px = PX0;
        uint256 firstHonest;
        for (uint256 c = 0; c < 3; c++) {
            vm.prank(alice);
            uint256 id = vault.withdraw(shares, 0, 10, new uint32[](0));
            if (c == 0) firstHonest = vault.withdrawal(id).assets;
            _nextBlocks(1);
            px = px * 985 / 1000;
            _setPx(px);
            _nextBlocks(_creditBlocks() - 1);
            _touch(px);
            _nextBlocks(2);
            vm.prank(keeper);
            vault.processWithdrawal(id);
            assertTrue(vault.withdrawal(id).resolved && vault.withdrawal(id).assets == 0, "cancelled again");
            assertEq(vault.balanceOf(alice), shares, "shares back again");
        }
        emit log_named_uint("alice: first honest payout  ", firstHonest);
        emit log_named_uint("alice: value after 3 cancels", _value(alice));
        emit log_named_int("position left (HYPE, 2 dec)", _szi());
        assertLt(_value(alice), firstHonest, "three cycles later she holds less than the first payout and is still in");
    }

    /// Hindsight: the same window, the price goes the other way (up 1.5%). The leader does not touch; Alice's fill
    /// is paid at 25 as quoted and the stayers keep the gain on the 400 HYPE. Two outcomes, both chosen by the leader
    /// after seeing the price: the stayers win either way, the leaver never does.
    function test_R13_1_priceUp_noTouch_leaverPaidAtTheOldPrice() public {
        uint256 shares = vault.balanceOf(alice);
        vm.prank(alice);
        uint256 id = vault.withdraw(shares, 0, 10, new uint32[](0));
        Withdrawal memory w = vault.withdrawal(id);
        _nextBlocks(1);
        _setPx(PX0 * 1015 / 1000);
        _nextBlocks(_creditBlocks() + 1);
        vm.prank(keeper);
        vault.processWithdrawal(id);
        assertEq(vault.withdrawal(id).assets, w.assets, "paid at 25");
    }

    /// The touch works until someone resolves, not only inside the credit window: 30 blocks after the window closed
    /// nobody has called `processWithdrawal`; the leader touches then and the honest fill is still cancelled.
    function test_R13_1_touchLongAfterTheWindow_stillCancels() public {
        uint256 shares = vault.balanceOf(alice);
        vm.prank(alice);
        uint256 id = vault.withdraw(shares, 0, 10, new uint32[](0));
        _nextBlocks(1);
        uint64 px = PX0 * 985 / 1000;
        _setPx(px);
        _nextBlocks(_creditBlocks() + 30);
        _touch(px);
        vm.prank(keeper);
        vault.processWithdrawal(id);
        assertTrue(vault.withdrawal(id).resolved && vault.withdrawal(id).assets == 0, "cancelled 40 blocks later");
        assertEq(vault.balanceOf(alice), shares);
    }
}
