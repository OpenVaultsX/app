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
///         that never fill, 30% of every fee, 70% of it paid by the depositors. Then the leader paid it alone, but as
///         USDC sent from the HyperCore account against a burn of their shares, which a late send could turn into an
///         inflated price for a block (review 5).
///
///         Now the leader pays the fee alone and in their own shares: their share of the vault (their shares /
///         supply) of the rate on at most the order cap, as shares at the withdrawal price, moved to the FeeRouter and
///         the leader referrer in the order's call. Nothing leaves the vault and nothing is burnt: the NAV, the
///         supply and the depositors' price are the same to the unit; the leader's second wallet gets at most 25% of
///         the shares the leader paid (the test base's share; the factory caps the trading fee's referral share at
///         50%), so every churned order costs the leader at least 75% of its fee net.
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

    /// @dev What the fee of `fee` USDC moves: the leader's shares worth it at the withdrawal price (the share price
    ///      here: mark at the oracle, no tokens), rounded up against the leader.
    function _sharesFor(OpenVault v, uint256 fee) internal view returns (uint256) {
        return Math.mulDiv(fee, v.totalSupply(), uint256(v.netAssets()), Math.Rounding.Ceil);
    }

    struct Snap {
        uint256 nav;
        uint256 price;
        uint256 alice;
        uint256 bob;
        uint256 leader;
        uint256 leaderShares;
        uint256 supply;
        uint256 routerShares;
        uint256 altShares;
    }

    function _snap(OpenVault v) internal view returns (Snap memory s) {
        s.nav = uint256(v.netAssets());
        s.price = v.sharePrice();
        s.alice = _value(v, alice);
        s.bob = _value(v, bob);
        s.leader = _value(v, leader);
        s.leaderShares = v.balanceOf(leader);
        s.supply = v.totalSupply();
        s.routerShares = v.balanceOf(address(feeRouter));
        s.altShares = v.balanceOf(leaderAlt);
    }

    /// @dev The NAV, the supply and the price are the same to the unit; the depositors' values with them.
    function _assertUnchangedForOthers(Snap memory a, Snap memory b) internal pure {
        assertEq(b.nav, a.nav, "the NAV is the same to the unit: nothing left the vault");
        assertEq(b.supply, a.supply, "the supply is the same to the unit: nothing burnt");
        assertEq(b.price, a.price, "the share price is the same to the wei");
        assertEq(b.alice, a.alice, "Alice loses nothing");
        assertEq(b.bob, a.bob, "Bob loses nothing");
    }

    /// @notice One reduce-only IOC (no position needed: HyperCore drops it, the fee is charged anyway) sized so the
    ///         first fee was 95% of the NAV. Before any fix: 76,949 of the 80,999 USDC left the vault in that call,
    ///         53,865 to the platform and 23,085 to the leader's second wallet; Alice's 50,000 became 2,500. With the
    ///         cap alone: 40.50 USDC from everyone, 20.50 of it Alice's. Now: the leader, 1.23% of the vault, pays
    ///         about 0.50 USDC in their own shares; Alice and Bob lose nothing; the second wallet gets 25% of those
    ///         shares; nothing leaves the vault.
    function test_oneReduceOnlyOrder_depositorsLoseNothing_leaderPaysTheirShare() public {
        Snap memory s0 = _snap(vault);
        uint256 bound = _leaderBound(vault);
        assertApproxEqAbs(s0.nav, 80_999e6, 1e6);
        assertApproxEqAbs(_capFee(vault), 40.5e6, 0.01e6, "the cap's fee: 10 bps of 50% of the NAV");
        assertApproxEqAbs(_leaderBps(vault), 123, 1, "the leader holds 1.23% of the vault");
        assertApproxEqAbs(bound, 0.5e6, 0.01e6, "the leader's share of it: about 0.50 USDC");
        uint256 shares = _sharesFor(vault, bound);

        uint64 sz = _drainSize(9500);
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, true, PX, sz, true, HLConstants.LIMIT_ORDER_TIF_IOC, 0);
        Snap memory s1 = _snap(vault);
        _assertUnchangedForOthers(s0, s1);
        uint256 moved = s0.leaderShares - s1.leaderShares;
        assertEq(moved, shares, "the leader's shares worth the capped fee moved, no more");
        assertEq(s1.routerShares - s0.routerShares + s1.altShares - s0.altShares, moved, "to the platform and the alt");
        assertEq(
            s1.altShares - s0.altShares, moved * REFERRAL_TRADE_SHARE_BPS / 10_000, "the second wallet got 25% of them"
        );
        assertGe(s0.leader - s1.leader + 1, bound, "the leader paid all of it");
        assertLe(s0.leader - s1.leader, bound + 2, "and no more than the rounding");
        _nextBlocks(2);
        _assertUnchangedForOthers(s0, _snap(vault));
    }

    /// @notice The same order at rest (GTC): nothing, whatever the owner's tunables say.
    function test_reduceOnlyRestingOrder_paysNothing() public {
        Snap memory s0 = _snap(vault);
        uint64 sz = _drainSize(9900);
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, true, PX, sz, true, HLConstants.LIMIT_ORDER_TIF_GTC, 7);
        Snap memory s1 = _snap(vault);
        _assertUnchangedForOthers(s0, s1);
        assertEq(s1.leaderShares, s0.leaderShares, "a resting order: no fee");
    }

    /// @notice With a position open the reduce-only close of all of it is charged on at most the cap, so a position
    ///         larger than the order cap (built in several orders, each under it) closes in one order for the
    ///         leader's share of one capped fee; the depositors' price does not move.
    function test_closingARealPosition_leaderPaysTheirShareOfTheCap() public {
        _openHypeLong(vault, 2000e8); // 2000 HYPE at 25 = 50,000 USD, 62% of the NAV, over the 50% order cap
        _nextBlocks(1);
        Snap memory s0 = _snap(vault);
        uint256 shares = _sharesFor(vault, _leaderBound(vault));
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, false, 25.2e8, 2000e8, true, HLConstants.LIMIT_ORDER_TIF_IOC, 0);
        Snap memory s1 = _snap(vault);
        assertEq(
            s0.leaderShares - s1.leaderShares,
            shares,
            "the leader's share of the rate on the whole cap: the order's notional is over it"
        );
        _assertUnchangedForOthers(s0, s1);
    }

    /// @notice The slow path, a loss for the leader: a leader who owns the leader referrer's wallet churns
    ///         non-filling opening IOCs at the order cap. Each costs the leader their share of the fee in their own
    ///         shares and hands 25% of those to their second wallet: a net loss of at least 75% of every fee, 9.5% of
    ///         their stake over 100 orders at the caps (10 bps, 100%), while Alice loses nothing and the vault keeps
    ///         everything. The vault's orders are public and every fee is an event, so a depositor sees the churn
    ///         anyway.
    function test_churn_leaderLosesAtLeast75PercentNet_depositorsNothing() public {
        VaultParams memory params = _params(TradingMode.Strict);
        params.maxOrderNotionalBps = 10_000;
        params.maxExposureBps = 500_000; // no exposure cap: the worst case
        OpenVault v = _createVault(params, CODE);
        _deposit(v, alice, 50_000e6);
        _nextBlocks(_creditBlocks() + 1);
        Snap memory s0 = _snap(v);
        uint256 paid;
        for (uint256 i = 0; i < 100; i++) {
            paid += _churnOnce(v, s0.price);
            _nextBlocks(1);
        }
        Snap memory s1 = _snap(v);
        _assertUnchangedForOthers(s0, s1);
        uint256 kickback = _value(v, leaderAlt) - s0.altShares * s0.price / v.PRICE_SCALE();
        assertLe(
            kickback,
            paid * REFERRAL_TRADE_SHARE_BPS / 10_000,
            "the second wallet got at most 25% of what the leader paid"
        );
        assertGe(kickback + 100, paid * REFERRAL_TRADE_SHARE_BPS / 10_000, "25% of each fee, each rounded down");
        assertGe(s0.leader - s1.leader + 100, paid, "the leader paid it all");
        assertGe(
            s0.leader - s1.leader - kickback,
            paid * (10_000 - REFERRAL_TRADE_SHARE_BPS) / 10_000,
            "net loss: at least 75% of the fees"
        );
        assertApproxEqAbs(
            (s1.routerShares - s0.routerShares) * s0.price / v.PRICE_SCALE(),
            paid - kickback,
            100,
            "the rest to the platform"
        );
        // Each order costs the leader 10 bps of their own stake (their share of 10 bps of the NAV), from which the
        // next is charged: 1 - (1 - 0.001)^100 = 9.52% of it over 100 orders.
        assertApproxEqRel(paid, s0.leader * 952 / 10_000, 0.01e18, "100 fees: 9.5% of the leader's stake");
    }

    /// @dev One churned order on `v`: an opening buy under the mark at the cap, which never fills. Returns the fee it
    ///      charged. The leader's value is down by it; the kickback is 25% of it: a net loss of at least 75% per
    ///      order; the price for everyone else is the same to the wei.
    function _churnOnce(OpenVault v, uint256 price0) internal returns (uint256 fee) {
        uint256 nav = uint256(v.netAssets());
        uint256 leaderBefore = _value(v, leader);
        uint64 sz = uint64(nav * 1e10 / PX);
        fee = Math.mulDiv(uint256(sz) * PX / 1e10 * FEE_BPS, v.balanceOf(leader), 10_000 * v.totalSupply());
        assertGt(fee, 0);
        uint256 shares = _sharesFor(v, fee);
        uint256 leaderShares = v.balanceOf(leader);
        vm.prank(leader);
        v.placeOrder(HYPE_PERP, true, PX, sz, false, HLConstants.LIMIT_ORDER_TIF_IOC, 0);
        assertEq(uint256(v.netAssets()), nav, "nothing left the vault");
        assertEq(leaderShares - v.balanceOf(leader), shares, "the leader's shares worth the fee moved");
        uint256 lost = leaderBefore - _value(v, leader);
        assertGe(lost + 1, fee, "the leader paid the fee");
        assertGe(
            lost + 1 - fee * REFERRAL_TRADE_SHARE_BPS / 10_000,
            fee * (10_000 - REFERRAL_TRADE_SHARE_BPS) / 10_000,
            "at least 75% of it net of the kickback"
        );
        assertEq(v.sharePrice(), price0, "the price for everyone else is the same to the wei");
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

    /// @notice A fee used to leave the NAV in the order's block and the leader's shares with it, and a late send
    ///         (knowledge W5) counted the fee again the next block while the shares were burnt: a withdrawal then was
    ///         priced high by that fee. Now nothing is sent: a withdrawal the block after a fee is priced exactly as
    ///         before it.
    function test_withdrawalAfterAFee_pricedExactlyAsBefore() public {
        uint256 nav0 = uint256(vault.netAssets());
        uint256 supply = vault.totalSupply();
        uint64 sz = _drainSize(9500);
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, true, PX, sz, true, HLConstants.LIMIT_ORDER_TIF_IOC, 0);
        assertEq(vault.totalSupply(), supply, "nothing burnt");
        vm.roll(block.number + 1);
        vm.warp(block.timestamp + 1);
        assertEq(uint256(vault.netAssets()), nav0, "the NAV is the same: nothing on its way out");
        uint256 shares = vault.balanceOf(alice);
        uint256 fair = shares * nav0 / supply;
        uint256 id = _requestWithdrawal(vault, alice, shares);
        assertTrue(_processUntilPaid(vault, id, new uint32[](0), 6), "paid");
        assertLe(_paidAssets(vault, id), fair, "Alice is paid what her shares are worth");
        assertApproxEqRel(_paidAssets(vault, id), fair, 2e15, "to the rounds' fills");
    }
}
