// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../../src/OpenVault.sol";
import {IOpenVault} from "../../src/interfaces/IOpenVault.sol";
import {PlatformTunables, TradingMode, VaultParams} from "../../src/types/VaultTypes.sol";
import {VaultTestBase} from "../utils/VaultTestBase.sol";

/// @title The platform trading fee cannot take anything from a depositor (regression of audit H-1, third time)
/// @notice First, `CoreOrders.platformTradeFee` charged `platformTradeFeeBps` of `sz × limitPx` on every strict order
///         when sent, filled or not, from the whole vault. A reduce-only perp order is not sized against the NAV
///         (HyperCore clamps it to the position), so one such order with a notional of about NAV / fee sent nearly
///         the whole vault from its HyperCore account to the platform's account and, 30% of it, to the leader's
///         referrer: a leader whose second wallet owns the referral code the vault was created with pocketed that
///         part (76,949 of 80,999 USDC in one call here). Then the fee was capped at the order cap (40.50 USDC per
///         order here), still charged from everyone: a leader with that wallet still profited from churning orders
///         that never fill, 30% of every fee, 70% of it paid by the depositors.
///
///         Now the leader pays the fee alone: their share of the vault (their shares / supply) of the rate on at most
///         the order cap, with their shares worth it burnt at the share price in the order's call. Depositors lose
///         nothing, to the wei; the leader's second wallet gets at most 30% of what the leader paid, so every churned
///         order costs the leader at least 70% of its fee net.
contract TradeFeeDrainTest is VaultTestBase {
    /// @dev The fee at its cap.
    uint16 internal constant FEE_BPS = 10;
    /// @dev 0.8% under the 25 USD oracle: inside the 1% price band, never fills a buy (the mark is at the oracle).
    uint64 internal constant PX = 24.8e8;
    bytes32 internal constant CODE = bytes32("leader-alt");

    /// @dev The leader's second wallet: owns the code the vault is created with, so it is the leader referrer.
    address internal leaderAlt = makeAddr("leaderAlt");
    OpenVault internal vault;

    function setUp() public override {
        super.setUp();
        CoreSimulatorLib.forceAccountActivation(builder);
        CoreSimulatorLib.forceAccountActivation(leaderAlt);
        _setTradeFee(FEE_BPS);
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
        vm.prank(leaderAlt);
        referralRouter.register("leader-alt");
        vault = _createVault(_params(TradingMode.Strict), CODE);
        assertEq(vault.leaderReferrer(), leaderAlt, "the leader's second wallet is the leader referrer");
        _deposit(vault, alice, 50_000e6);
        _deposit(vault, bob, 30_000e6);
        _nextBlocks(_creditBlocks() + 1);
    }

    function _setTradeFee(uint16 bps) internal {
        PlatformTunables memory t = factory.tunables();
        t.platformTradeFeeBps = bps;
        vm.prank(owner);
        factory.setTunables(t);
    }

    function _value(OpenVault v, address holder) internal view returns (uint256) {
        return v.balanceOf(holder) * v.sharePrice() / v.PRICE_SCALE();
    }

    function _spot(address who) internal returns (uint256) {
        return hyperCore.readSpotBalance(who, 0).total / 100;
    }

    /// @dev The reduce-only order whose fee, before the first fix, was `targetBps` of the NAV.
    function _drainSize(uint256 targetBps) internal view returns (uint64) {
        uint256 nav = uint256(vault.netAssets());
        uint256 notional = nav * targetBps / FEE_BPS; // fee = notional × FEE_BPS / 10_000 = nav × targetBps / 10_000
        return uint64(notional * 1e10 / PX);
    }

    /// @dev The most one order is charged: the fee rate on the order cap (a sized order at the cap).
    function _capFee(OpenVault v) internal view returns (uint256) {
        return uint256(v.netAssets()) * v.maxOrderNotionalBps() / 10_000 * FEE_BPS / 10_000;
    }

    /// @dev The leader's share of the vault, in basis points.
    function _leaderBps(OpenVault v) internal view returns (uint256) {
        return v.balanceOf(leader) * 10_000 / v.totalSupply();
    }

    /// @dev The most the leader pays for one order: their share of the capped fee.
    function _leaderBound(OpenVault v) internal view returns (uint256) {
        return Math.mulDiv(_capFee(v), v.balanceOf(leader), v.totalSupply());
    }

    /// @dev The share price for everyone but the leader: the same to the wei, or a wei up where the burn rounded
    ///      against the leader.
    function _assertPriceKept(OpenVault v, uint256 before) internal view {
        assertGe(v.sharePrice(), before, "the share price never falls for a trading fee");
        assertLe(v.sharePrice(), before + 1, "the same to the wei");
    }

    /// @notice One reduce-only IOC (no position needed: HyperCore drops it, the fee is sent anyway) sized so the
    ///         first fee was 95% of the NAV. Before any fix: 76,949 of the 80,999 USDC left the vault in that call,
    ///         53,865 to the platform and 23,085 to the leader's second wallet; Alice's 50,000 became 2,500. With the
    ///         cap alone: 40.50 USDC from everyone, 20.50 of it Alice's. Now: the leader, 1.23% of the vault, pays
    ///         about 0.50 USDC from their own shares; Alice and Bob lose nothing; the second wallet gets 30% of 0.50.
    function test_oneReduceOnlyOrder_depositorsLoseNothing_leaderPaysTheirShare() public {
        Snap memory s0 = _snap(vault);
        uint256 bound = _leaderBound(vault);
        assertApproxEqAbs(s0.nav, 80_999e6, 1e6);
        assertApproxEqAbs(_capFee(vault), 40.5e6, 0.01e6, "the cap's fee: 10 bps of 50% of the NAV");
        assertApproxEqAbs(_leaderBps(vault), 123, 1, "the leader holds 1.23% of the vault");
        assertApproxEqAbs(bound, 0.5e6, 0.01e6, "the leader's share of it: about 0.50 USDC");

        uint64 sz = _drainSize(9500);
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, true, PX, sz, true, HLConstants.LIMIT_ORDER_TIF_IOC, 0);
        Snap memory s1 = _snap(vault);
        uint256 taken = s0.nav - s1.nav;
        assertLe(taken, bound, "one order takes at most the leader's share of the capped fee off the NAV");
        assertGt(taken, 0, "the fee is still charged, on the capped notional");
        uint256 burnt = s0.leaderShares - s1.leaderShares;
        assertEq(s1.supply, s0.supply - burnt, "the burnt shares were the leader's");
        _assertPriceKept(vault, s0.price);
        assertGe(s1.alice, s0.alice, "Alice loses nothing");
        assertGe(s1.bob, s0.bob, "Bob loses nothing");
        assertGe(s0.leader - s1.leader, taken, "the leader paid all of it");
        assertLe(s0.leader - s1.leader, taken + 2, "and no more than the rounding");
        _nextBlocks(2);

        Snap memory s2 = _snap(vault);
        uint256 left = s2.builderSpot - s0.builderSpot + s2.altSpot - s0.altSpot;
        assertEq(left, taken, "what reached the platform and the referrer together is what the leader paid");
        assertEq(s2.altSpot - s0.altSpot, taken * 3000 / 10_000, "the second wallet got 30% of it");
        assertLe(s2.altSpot - s0.altSpot, (s0.leader - s2.leader) * 3000 / 10_000 + 1, "of the leader's");
        _assertPriceKept(vault, s0.price);
        assertGe(s2.alice, s0.alice, "Alice loses nothing once the send landed");
        assertApproxEqAbs(s2.nav, s0.nav - taken, 2, "counted once");
    }

    struct Snap {
        uint256 nav;
        uint256 price;
        uint256 alice;
        uint256 bob;
        uint256 leader;
        uint256 leaderShares;
        uint256 supply;
        uint256 builderSpot;
        uint256 altSpot;
    }

    function _snap(OpenVault v) internal returns (Snap memory s) {
        s.nav = uint256(v.netAssets());
        s.price = v.sharePrice();
        s.alice = _value(v, alice);
        s.bob = _value(v, bob);
        s.leader = _value(v, leader);
        s.leaderShares = v.balanceOf(leader);
        s.supply = v.totalSupply();
        s.builderSpot = _spot(builder);
        s.altSpot = _spot(leaderAlt);
    }

    /// @notice The same order at rest (GTC): nothing, whatever the owner's tunables say.
    function test_reduceOnlyRestingOrder_paysNothing() public {
        uint256 nav0 = uint256(vault.netAssets());
        uint256 supply = vault.totalSupply();
        uint64 sz = _drainSize(9900);
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, true, PX, sz, true, HLConstants.LIMIT_ORDER_TIF_GTC, 7);
        assertEq(uint256(vault.netAssets()), nav0, "a resting order: no fee");
        assertEq(vault.totalSupply(), supply, "no burn");
    }

    /// @notice With a position open the reduce-only close of all of it is charged on at most the cap, so a position
    ///         larger than the order cap (built in several orders, each under it) closes in one order for the
    ///         leader's share of one capped fee; the depositors' price does not move.
    function test_closingARealPosition_leaderPaysTheirShareOfTheCap() public {
        _openHypeLong(vault, 2000e8); // 2000 HYPE at 25 = 50,000 USD, 62% of the NAV, over the 50% order cap
        _nextBlocks(1);
        uint256 nav0 = uint256(vault.netAssets());
        uint256 price0 = vault.sharePrice();
        uint256 bound = _leaderBound(vault);
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, false, 25.2e8, 2000e8, true, HLConstants.LIMIT_ORDER_TIF_IOC, 0);
        uint256 taken = nav0 - uint256(vault.netAssets());
        assertEq(taken, bound, "the leader's share of the rate on the whole cap: the order's notional is over it");
        _assertPriceKept(vault, price0);
    }

    /// @notice The slow path, now a loss for the leader: a leader who owns the leader referrer's wallet churns
    ///         non-filling opening IOCs at the order cap. Each costs the leader their share of the fee from their own
    ///         shares and returns 30% of that to their second wallet: a net loss of at least 70% of every fee, 9.5% of
    ///         their stake over 100 orders at the caps (10 bps, 100%), while Alice loses nothing. The vault's orders
    ///         are public and every fee is an event, so a depositor sees the churn anyway.
    function test_churn_leaderLosesAtLeast70PercentNet_depositorsNothing() public {
        VaultParams memory params = _params(TradingMode.Strict);
        params.maxOrderNotionalBps = 10_000;
        params.maxExposureBps = 500_000; // no exposure cap: the worst case
        OpenVault v = _createVault(params, CODE);
        _deposit(v, alice, 50_000e6);
        _nextBlocks(_creditBlocks() + 1);
        uint256 nav0 = uint256(v.netAssets());
        uint256 alice0 = _value(v, alice);
        uint256 leader0 = _value(v, leader);
        uint256 alt0 = _spot(leaderAlt);
        uint256 builder0 = _spot(builder);
        uint256 paid;
        for (uint256 i = 0; i < 100; i++) {
            paid += _churnOnce(v, v.sharePrice());
            _nextBlocks(1);
        }
        assertGe(_value(v, alice), alice0, "Alice loses nothing over 100 churned orders");
        assertApproxEqAbs(nav0 - uint256(v.netAssets()), paid, 2, "the NAV is down by what the leader paid");
        uint256 kickback = _spot(leaderAlt) - alt0;
        assertLe(kickback, paid * 3000 / 10_000, "the second wallet got at most 30% of what the leader paid");
        assertGe(kickback + 100, paid * 3000 / 10_000, "30% of each fee, each rounded down");
        assertGe(leader0 - _value(v, leader), paid, "the leader paid it all");
        assertGe(leader0 - _value(v, leader) - kickback, paid * 7000 / 10_000, "net loss: at least 70% of the fees");
        assertEq(_spot(builder) - builder0, paid - kickback, "the rest to the platform");
        // Each order costs the leader 10 bps of their own stake (their share of 10 bps of the NAV), from which the
        // next is charged: 1 - (1 - 0.001)^100 = 9.52% of it over 100 orders.
        assertApproxEqRel(paid, leader0 * 952 / 10_000, 0.01e18, "100 fees: 9.5% of the leader's stake");
    }

    /// @dev One churned order on `v`: an opening buy under the mark at the cap, which never fills. Returns the fee.
    ///      The leader's value is down by it; the kickback is 30% of it: a net loss of at least 70% per order; the
    ///      price for everyone else keeps.
    function _churnOnce(OpenVault v, uint256 price0) internal returns (uint256 fee) {
        uint256 nav = uint256(v.netAssets());
        uint256 leaderBefore = _value(v, leader);
        uint256 bound = Math.mulDiv(nav * FEE_BPS / 10_000, v.balanceOf(leader), v.totalSupply());
        vm.prank(leader);
        v.placeOrder(HYPE_PERP, true, PX, uint64(nav * 1e10 / PX), false, HLConstants.LIMIT_ORDER_TIF_IOC, 0);
        fee = nav - uint256(v.netAssets());
        assertLe(fee, bound, "each order within the leader's share of the bound");
        assertGt(fee, 0);
        uint256 lost = leaderBefore - _value(v, leader);
        assertGe(lost, fee, "the leader paid the fee");
        assertGe(lost - fee * 3000 / 10_000, fee * 7000 / 10_000, "at least 70% of it net of the kickback");
        _assertPriceKept(v, price0);
    }

    /// @notice Spot orders were bounded already (every spot order is sized against the NAV), as were opening perp
    ///         orders: an order over the cap is refused, not charged.
    function test_sizedOrders_overTheCapAreRefusedNotCharged() public {
        uint256 nav = uint256(vault.netAssets());
        uint64 sz = uint64(nav * 1e10 / PX); // 100% of the NAV, over the 50% cap
        vm.prank(leader);
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.OrderTooLarge.selector, uint256(sz) * PX / 1e10, nav / 2));
        vault.placeOrder(HYPE_PERP, true, PX, sz, false, HLConstants.LIMIT_ORDER_TIF_IOC, 0);
        assertEq(uint256(vault.netAssets()), nav, "nothing charged");
    }

    /// @notice A fee leaves the NAV in the order's block (`_tradeFeeOut`) and the leader's shares with it; HyperCore
    ///         shows it gone from the next block in the simulator. Between the two, if an action lands late (knowledge
    ///         W5: up to a few seconds), the NAV counts the fee again while the shares are burnt: a withdrawal is
    ///         priced high, by at most that one fee (the leader's share of the capped fee, about 0.50 USDC here).
    function test_feeLandingLate_withdrawalOverpaidByAtMostOneFee() public {
        uint256 nav0 = uint256(vault.netAssets());
        uint64 sz = _drainSize(9500);
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, true, PX, sz, true, HLConstants.LIMIT_ORDER_TIF_IOC, 0);
        uint256 taken = nav0 - uint256(vault.netAssets());
        uint256 supply = vault.totalSupply();
        // The next block without HyperCore running the send: the NAV counts the fee again.
        vm.roll(block.number + 1);
        vm.warp(block.timestamp + 1);
        assertEq(uint256(vault.netAssets()), nav0, "the fee is back in the NAV until HyperCore shows it gone");
        uint256 shares = vault.balanceOf(alice);
        uint256 fair = shares * (nav0 - taken) / supply;
        uint256 id = _requestWithdrawal(vault, alice, shares);
        uint256 over = _owed(vault, id) - fair;
        assertLe(over, taken, "the overpayment is at most the one fee");
        assertLe(over, taken * shares / supply + 2, "Alice's share of it, in fact");
    }
}
