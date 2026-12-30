// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {Vm} from "forge-std/Vm.sol";

import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";

import {OpenVault} from "../src/OpenVault.sol";
import {VaultFactory} from "../src/VaultFactory.sol";
import {IOpenVault, IOpenVaultCore} from "../src/interfaces/IOpenVault.sol";
import {PlatformTunables, TradingMode, VaultParams} from "../src/types/VaultTypes.sol";
import {VaultTestBase} from "./utils/VaultTestBase.sol";

/// @notice The platform's trading fee on a strict vault's market orders, paid by the leader alone and in their own
///         shares: `tunables().platformTradeFeeBps` of a market order's notional (at most the order cap) × the
///         leader's share of the vault (their shares / supply), as shares at the withdrawal price (rounded up), moved
///         from the leader to the FeeRouter in the same call as the order. Nothing is sent on HyperCore and nothing is
///         burnt, so the NAV, the supply and every other holder's price are the same to the unit (review 5). Nothing
///         on resting orders, on the vault's own closes for a withdrawal or the stop; the cap; a change reaches
///         existing vaults; an opening order the leader's shares cannot cover is refused, a closing one pays nothing;
///         the FeeRouter redeems the shares.
contract PlatformTradeFeeTest is VaultTestBase {
    uint16 internal constant FEE_BPS = 5;
    uint64 internal constant PX = 25e8;
    uint64 internal constant SZ = 4e8;
    /// @dev 4 HYPE at 25 USD = 100 USD; 5 bps of it is what a sized order at this notional is charged, before the
    ///      leader's share.
    uint256 internal constant NOTIONAL = 100e6;
    uint256 internal constant FULL_FEE = NOTIONAL * FEE_BPS / 10_000;

    OpenVault internal vault;

    function setUp() public override {
        super.setUp();
        _setTradeFee(FEE_BPS);
        _mockOraclePx(HYPE_PERP, HYPE_ORACLE_RAW);
        CoreSimulatorLib.setMarkPx(HYPE_PERP, HYPE_ORACLE_RAW);
        vault = _createVault(TradingMode.Strict);
        _deposit(vault, alice, 1000e6);
        _nextBlocks(_creditBlocks() + 1);
    }

    function _setTradeFee(uint16 bps) internal {
        PlatformTunables memory t = factory.tunables();
        t.platformTradeFeeBps = bps;
        vm.prank(owner);
        factory.setTunables(t);
    }

    function _order(uint8 tif, bool reduceOnly, uint128 cloid) internal {
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, true, PX, SZ, reduceOnly, tif, cloid);
    }

    /// @dev What `v`'s next market order of `notional` (already capped) costs: the leader's share of the rate on it,
    ///      and the leader's shares that move for it (worth the fee at the withdrawal price, rounded up; with the mark
    ///      at the oracle and no tokens that price is the share price).
    function _quote(OpenVault v, uint256 notional, uint16 bps) internal view returns (uint256 fee, uint256 shares) {
        uint256 supply = v.totalSupply();
        fee = Math.mulDiv(notional * bps, v.balanceOf(leader), 10_000 * supply);
        shares = fee == 0 ? 0 : Math.mulDiv(fee, supply, uint256(v.netAssets()), Math.Rounding.Ceil);
    }

    /// @dev The order cap: the most one order is charged on.
    function _cap(OpenVault v) internal view returns (uint256) {
        return uint256(v.netAssets()) * v.maxOrderNotionalBps() / 10_000;
    }

    function _value(OpenVault v, address holder) internal view returns (uint256) {
        return v.balanceOf(holder) * v.sharePrice() / v.PRICE_SCALE();
    }

    /// @dev Everything but the leader's and the platform's balances is the same to the unit: the NAV, the supply,
    ///      the share price (at the mark and at both quotes) and Alice's value.
    struct Snap {
        int256 nav;
        uint256 supply;
        uint256 price;
        uint256 depositQuote;
        uint256 withdrawalQuote;
        uint256 alice;
        uint256 leader;
        uint256 router;
    }

    function _snap(OpenVault v) internal view returns (Snap memory s) {
        s.nav = v.netAssets();
        s.supply = v.totalSupply();
        s.price = v.sharePrice();
        (s.depositQuote, s.withdrawalQuote) = v.quotePrices();
        s.alice = v.balanceOf(alice) * s.price / v.PRICE_SCALE();
        s.leader = v.balanceOf(leader);
        s.router = v.balanceOf(address(feeRouter));
    }

    function _assertUnchangedForOthers(Snap memory before, Snap memory after_) internal pure {
        assertEq(after_.nav, before.nav, "the NAV is the same to the unit: nothing left the vault");
        assertEq(after_.supply, before.supply, "the supply is the same to the unit: nothing burnt");
        assertEq(after_.price, before.price, "the share price is the same to the wei");
        assertEq(after_.depositQuote, before.depositQuote, "the deposit price too");
        assertEq(after_.withdrawalQuote, before.withdrawalQuote, "and the withdrawal price");
        assertEq(after_.alice, before.alice, "Alice's value did not move");
    }

    /// @dev CoreWriter actions `vault_` sent in the recorded logs.
    function _actionsFrom(Vm.Log[] memory logs, address vault_) internal pure returns (uint256 n) {
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].topics[0] == RawAction.selector && address(uint160(uint256(logs[i].topics[1]))) == vault_) n++;
        }
    }

    /// @notice A market order: the leader's share of the fee (about half here: the seed and Alice's deposit are
    ///         equal), as their shares at the withdrawal price, moves to the FeeRouter in the same call. The order is
    ///         the only CoreWriter action; the NAV, the supply, every price and Alice's value are the same to the unit,
    ///         now and later.
    function test_marketOrder_leaderPaysTheirShareInShares_nothingSent() public {
        Snap memory s0 = _snap(vault);
        (uint256 fee, uint256 shares) = _quote(vault, NOTIONAL, FEE_BPS);
        assertApproxEqRel(fee, FULL_FEE / 2, 0.01e18, "the leader's share of the fee: about half");
        assertLt(fee, FULL_FEE, "less than a sized order's whole fee");

        vm.recordLogs();
        vm.expectEmit(true, false, false, true, address(vault));
        emit IOpenVault.PlatformTradeFeePaid(HYPE_PERP, NOTIONAL, fee, address(feeRouter), shares);
        _order(HLConstants.LIMIT_ORDER_TIF_IOC, false, 0);
        assertEq(_actionsFrom(vm.getRecordedLogs(), address(vault)), 1, "the order alone: nothing sent on HyperCore");

        Snap memory s1 = _snap(vault);
        _assertUnchangedForOthers(s0, s1);
        assertEq(s0.leader - s1.leader, shares, "the leader's shares moved");
        assertEq(s1.router - s0.router, shares, "to the FeeRouter");
        _nextBlocks(1);
        Snap memory s2 = _snap(vault);
        _assertUnchangedForOthers(s0, s2);
        assertEq(s2.router, s1.router);
    }

    /// @notice Resting orders (Gtc, Alo) pay nothing: no shares move.
    function test_restingOrders_payNothing() public {
        Snap memory s0 = _snap(vault);
        _order(HLConstants.LIMIT_ORDER_TIF_GTC, false, 1);
        _order(HLConstants.LIMIT_ORDER_TIF_ALO, false, 2);
        Snap memory s1 = _snap(vault);
        _assertUnchangedForOthers(s0, s1);
        assertEq(s1.leader, s0.leader, "resting orders: no fee");
        assertEq(s1.router, s0.router);
    }

    function test_reduceOnlyMarketOrder_paysTheLeadersShare() public {
        _openHypeLong(vault, SZ);
        _nextBlocks(1);
        Snap memory s0 = _snap(vault);
        (uint256 fee, uint256 shares) = _quote(vault, NOTIONAL, FEE_BPS);
        vm.expectEmit(true, false, false, true, address(vault));
        emit IOpenVault.PlatformTradeFeePaid(HYPE_PERP, NOTIONAL, fee, address(feeRouter), shares);
        _order(HLConstants.LIMIT_ORDER_TIF_IOC, true, 0);
        Snap memory s1 = _snap(vault);
        _assertUnchangedForOthers(s0, s1);
        assertEq(s0.leader - s1.leader, shares);
    }

    /// @notice The fee follows the leader's share of the vault: a leader alone pays the whole fee of a sized order,
    ///         one with half the vault half of it, one with 1% a hundredth.
    function test_feeScalesWithTheLeadersShare() public {
        // 100%: the leader alone (the dead shares aside).
        OpenVault alone = _createVault(TradingMode.Strict);
        _nextBlocks(_creditBlocks() + 1);
        (uint256 fee100, uint256 shares100) = _quote(alone, NOTIONAL, FEE_BPS);
        assertApproxEqAbs(fee100, FULL_FEE, 1, "alone: the whole fee");
        uint256 leaderBefore = alone.balanceOf(leader);
        vm.expectEmit(true, false, false, true, address(alone));
        emit IOpenVault.PlatformTradeFeePaid(HYPE_PERP, NOTIONAL, fee100, address(feeRouter), shares100);
        vm.prank(leader);
        alone.placeOrder(HYPE_PERP, true, PX, SZ, false, HLConstants.LIMIT_ORDER_TIF_IOC, 0);
        assertEq(leaderBefore - alone.balanceOf(leader), shares100, "the whole fee's shares from the leader");

        // 50%: the setUp vault (Alice's deposit equals the seed).
        (uint256 fee50,) = _quote(vault, NOTIONAL, FEE_BPS);
        assertApproxEqRel(fee50, FULL_FEE / 2, 0.01e18, "half the vault: half the fee");

        // 1%: Alice holds 99 times the seed.
        OpenVault small = _createVault(TradingMode.Strict);
        _fund(alice, 99_000e6);
        _deposit(small, alice, 99_000e6);
        _nextBlocks(_creditBlocks() + 1);
        (uint256 fee1, uint256 shares1) = _quote(small, NOTIONAL, FEE_BPS);
        assertApproxEqRel(fee1, FULL_FEE / 100, 0.02e18, "1% of the vault: 1% of the fee");
        Snap memory s0 = _snap(small);
        vm.expectEmit(true, false, false, true, address(small));
        emit IOpenVault.PlatformTradeFeePaid(HYPE_PERP, NOTIONAL, fee1, address(feeRouter), shares1);
        vm.prank(leader);
        small.placeOrder(HYPE_PERP, true, PX, SZ, false, HLConstants.LIMIT_ORDER_TIF_IOC, 0);
        _assertUnchangedForOthers(s0, _snap(small));
        assertEq(_value(small, alice), s0.alice, "Alice, with 99% of the vault, pays nothing");
    }

    /// @notice Rounding: the shares moved are the fee's worth at the withdrawal price rounded up, so the leader pays
    ///         the fee and at most one unit more; nothing else moves at all.
    function test_rounding_againstTheLeader_neverTheHolders() public {
        for (uint256 i = 0; i < 5; i++) {
            uint64 sz = uint64((i + 1) * 1.37e8);
            uint256 notional = uint256(sz) * PX / 1e10;
            Snap memory s0 = _snap(vault);
            (uint256 fee, uint256 shares) = _quote(vault, notional, FEE_BPS);
            assertEq(
                shares, Math.mulDiv(fee, s0.supply, uint256(s0.nav), Math.Rounding.Ceil), "ceil(fee x supply / nav)"
            );
            vm.prank(leader);
            vault.placeOrder(HYPE_PERP, true, PX, sz, false, HLConstants.LIMIT_ORDER_TIF_IOC, 0);
            Snap memory s1 = _snap(vault);
            assertEq(s0.leader - s1.leader, shares, "moved exactly");
            uint256 worth = Math.mulDiv(shares, s0.withdrawalQuote, vault.PRICE_SCALE());
            assertGe(worth + 1, fee, "the shares moved are worth the fee");
            assertLe(worth, fee + 1, "and at most a unit more");
            _assertUnchangedForOthers(s0, s1);
            _nextBlocks(1);
        }
    }

    /// @notice A leader with no shares pays nothing (their share of the fee is 0) and nothing is taken from anyone
    ///         else: a reduce-only order passes with a fee of 0, as does an opening one (the vault has no minimum leader
    ///         share, so there is no stake to fall under).
    function test_leaderWithNoShares_reduceOnlyPassesWithNoFee() public {
        uint256 id = _withdraw(vault, leader, vault.balanceOf(leader));
        assertTrue(_paid(vault, id));
        assertEq(vault.balanceOf(leader), 0);
        _nextBlocks(_creditBlocks() + 1);
        Snap memory s0 = _snap(vault);
        _order(HLConstants.LIMIT_ORDER_TIF_IOC, true, 0);
        _order(HLConstants.LIMIT_ORDER_TIF_IOC, false, 0);
        Snap memory s1 = _snap(vault);
        _assertUnchangedForOthers(s0, s1);
        assertEq(s1.router, s0.router, "no leader shares: no fee");
    }

    /// @dev A strict vault whose leader must keep half of it, with Alice's deposit sized to leave the leader
    ///      `room` shares above that floor (a fraction of a share: less than one fee's worth at the order cap).
    function _flooredVault(uint32[] memory markets, uint256 room) internal returns (OpenVault v) {
        VaultParams memory params = _params(TradingMode.Strict);
        params.minLeaderShareBps = 5000;
        if (markets.length > 0) params.markets = markets;
        v = _createVault(params);
        _nextBlocks(_creditBlocks() + 1);
        // Alice may get at most leader - dead shares (the leader's share then exactly half); `room` fewer.
        uint256 target = v.balanceOf(leader) - v.DEAD_SHARES() - room;
        _deposit(v, alice, Math.mulDiv(target, uint256(v.netAssets()), v.totalSupply()));
        _nextBlocks(_creditBlocks() + 1);
    }

    /// @dev The leader's shares above the floor, which a move leaves where it is: (held - s) x BPS >= supply x minBps.
    function _free(OpenVault v) internal view returns (uint256) {
        uint256 held = v.balanceOf(leader);
        uint256 floor_ = Math.ceilDiv(v.totalSupply() * v.minLeaderShareBps(), 10_000);
        return held > floor_ ? held - floor_ : 0;
    }

    /// @notice A vault with a minimum leader share: a market order that may open and whose fee would take the leader
    ///         under it reverts `LeaderStakeTooLow`; the same order reduce-only passes with a fee of 0, as does a spot
    ///         sell. Closing is never blocked by the fee. A fee the free shares cover leaves the leader at or above
    ///         the minimum (the move does not shrink the supply, unlike the burn it replaces).
    function test_minimumLeaderShare_openingRefused_closingFree() public {
        _setTradeFee(10);
        // The leader a hair over half of a vault whose floor is half: about 0.10 USDC of their 1000 may go (Alice
        // holds `room` fewer shares than the leader less the dead ones, so half the room is above the floor).
        OpenVault v = _flooredVault(new uint32[](0), 2e17);
        uint256 free = _free(v);
        assertApproxEqAbs(free, 1e17, 1e12, "a tenth of a share free");
        uint64 big = uint64(_cap(v) * 1e10 / PX); // at the order cap: fee 10 bps x 1000 x 50% = 0.5 USDC
        (uint256 fee, uint256 shares) = _quote(v, uint256(big) * PX / 1e10, 10);
        assertGt(shares, free, "the fee's shares are more than may go");
        vm.prank(leader);
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.LeaderStakeTooLow.selector, shares, free));
        v.placeOrder(HYPE_PERP, true, PX, big, false, HLConstants.LIMIT_ORDER_TIF_IOC, 0);

        Snap memory s0 = _snap(v);
        vm.prank(leader);
        v.placeOrder(HYPE_PERP, true, PX, big, true, HLConstants.LIMIT_ORDER_TIF_IOC, 0);
        Snap memory s1 = _snap(v);
        _assertUnchangedForOthers(s0, s1);
        assertEq(s1.leader, s0.leader, "reduce-only: passes, pays nothing");
        assertGt(fee, 0);

        // A smaller opening order, whose shares fit above the floor, pays as usual and keeps the minimum.
        (fee, shares) = _quote(v, NOTIONAL, 10);
        assertLe(shares, _free(v));
        vm.expectEmit(true, false, false, true, address(v));
        emit IOpenVault.PlatformTradeFeePaid(HYPE_PERP, NOTIONAL, fee, address(feeRouter), shares);
        vm.prank(leader);
        v.placeOrder(HYPE_PERP, true, PX, SZ, false, HLConstants.LIMIT_ORDER_TIF_IOC, 0);
        assertGe(v.balanceOf(leader) * 10_000, v.totalSupply() * v.minLeaderShareBps(), "still at the minimum");
    }

    /// @notice A spot sell is a closing order too: with the leader at the floor it passes and pays nothing.
    function test_minimumLeaderShare_spotSellIsClosing() public {
        _setTradeFee(10);
        _allowSpot(HYPE_SPOT);
        uint32[] memory markets = new uint32[](2);
        (markets[0], markets[1]) = (HYPE_PERP, HYPE_SPOT_ASSET);
        OpenVault v = _flooredVault(markets, 1e17);
        uint64 big = uint64(_cap(v) * 1e10 / PX);
        vm.prank(leader);
        vm.expectRevert();
        v.placeOrder(HYPE_SPOT_ASSET, true, PX, big, false, HLConstants.LIMIT_ORDER_TIF_IOC, 0);
        Snap memory s0 = _snap(v);
        vm.prank(leader);
        v.placeOrder(HYPE_SPOT_ASSET, false, PX, big, false, HLConstants.LIMIT_ORDER_TIF_IOC, 0);
        Snap memory s1 = _snap(v);
        _assertUnchangedForOthers(s0, s1);
        assertEq(s1.leader, s0.leader, "a spot sell at the floor: passes, nothing moves");
    }

    /// @notice The leader's own deposit locks their shares for the vault's lock-up, as anyone's; the fee's shares move
    ///         through the lock (the fee is not the leader cashing out), while their withdrawal still waits.
    function test_leaderLockup_feeStillMoves_withdrawalStillLocked() public {
        VaultParams memory params = _params(TradingMode.Strict);
        params.lockupSeconds = 1 days;
        OpenVault v = _createVault(params);
        _deposit(v, alice, 1000e6);
        _nextBlocks(_creditBlocks() + 1);
        _fund(leader, 100e6);
        _deposit(v, leader, 100e6);
        _nextBlocks(_creditBlocks() + 1);
        assertGt(v.lockedUntil(leader), block.timestamp, "locked");
        uint256 leaderBefore = v.balanceOf(leader);
        (uint256 fee, uint256 shares) = _quote(v, NOTIONAL, FEE_BPS);
        assertGt(fee, 0);
        vm.prank(leader);
        v.placeOrder(HYPE_PERP, true, PX, SZ, false, HLConstants.LIMIT_ORDER_TIF_IOC, 0);
        assertEq(leaderBefore - v.balanceOf(leader), shares, "moved through the lock");
        uint64 until = v.lockedUntil(leader);
        vm.prank(leader);
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.SharesLocked.selector, until));
        v.withdraw(1e18, 0, WITHDRAW_SLIPPAGE_BPS, new uint32[](0));
    }

    /// @notice With a rate of 0 nothing moves. The fee goes to the FeeRouter, not the builder: a factory without a
    ///         builder charges it all the same.
    function test_rateZero_nothingMoves_noBuilderStillCharged() public {
        _setTradeFee(0);
        Snap memory s0 = _snap(vault);
        _order(HLConstants.LIMIT_ORDER_TIF_IOC, false, 0);
        Snap memory s1 = _snap(vault);
        _assertUnchangedForOthers(s0, s1);
        assertEq(s1.leader, s0.leader, "rate 0: nothing moves");

        vm.prank(owner);
        factory.setBuilder(address(0), 0);
        OpenVault plain = _createVault(TradingMode.Strict);
        _setTradeFee(FEE_BPS);
        _nextBlocks(_creditBlocks() + 1);
        (uint256 fee, uint256 shares) = _quote(plain, NOTIONAL, FEE_BPS);
        assertGt(shares, 0);
        vm.expectEmit(true, false, false, true, address(plain));
        emit IOpenVault.PlatformTradeFeePaid(HYPE_PERP, NOTIONAL, fee, address(feeRouter), shares);
        vm.prank(leader);
        plain.placeOrder(HYPE_PERP, true, PX, SZ, false, HLConstants.LIMIT_ORDER_TIF_IOC, 0);
        assertEq(plain.balanceOf(address(feeRouter)), shares, "no builder: the FeeRouter is paid all the same");
    }

    /// @notice A change of the tunable reaches a vault created before it, from its next order.
    function test_rateChange_reachesExistingVaults() public {
        _setTradeFee(10);
        (uint256 fee, uint256 shares) = _quote(vault, NOTIONAL, 10);
        vm.expectEmit(true, false, false, true, address(vault));
        emit IOpenVault.PlatformTradeFeePaid(HYPE_PERP, NOTIONAL, fee, address(feeRouter), shares);
        _order(HLConstants.LIMIT_ORDER_TIF_IOC, false, 0);
    }

    function test_cap_enforcedInSetTunablesAndTheConstructor() public {
        PlatformTunables memory t = factory.tunables();
        t.platformTradeFeeBps = 11;
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(VaultFactory.InvalidParams.selector, "platformTradeFeeBps"));
        factory.setTunables(t);
        t.platformTradeFeeBps = 10;
        vm.prank(owner);
        factory.setTunables(t);
        assertEq(factory.tunables().platformTradeFeeBps, 10);
        assertEq(factory.MAX_PLATFORM_TRADE_FEE_BPS(), 10);
    }

    /// @notice The vault's own closes pay no fee: a withdrawal's closing round and the stop's closes send orders from
    ///         the same account, with no shares moved to the platform.
    function test_closesForAWithdrawalAndTheStop_payNoFee() public {
        _openHypeLong(vault, 20e8);
        _nextBlocks(1);
        uint256 leaderShares = vault.balanceOf(leader);
        uint256 router = vault.balanceOf(address(feeRouter));
        uint256 shares = vault.balanceOf(alice);
        vm.prank(alice);
        vault.withdraw(shares, 0, WITHDRAW_SLIPPAGE_BPS, new uint32[](0));
        assertEq(vault.balanceOf(address(feeRouter)), router, "a withdrawal's closes: no fee");
        _nextBlocks(1);
        _stop(vault);
        assertEq(vault.balanceOf(address(feeRouter)), router, "the stop's closes: no fee");
        assertEq(vault.balanceOf(leader), leaderShares, "the leader's shares untouched");
    }

    /// @notice The platform redeems the fee's shares as it does its performance fee shares: the FeeRouter's owner
    ///         withdraws them from the vault and the USDC lands at the FeeRouter, the fee's worth.
    function test_feeRouterRedeemsTheFeeShares() public {
        (uint256 fee, uint256 shares) = _quote(vault, NOTIONAL, FEE_BPS);
        _order(HLConstants.LIMIT_ORDER_TIF_IOC, false, 0);
        assertEq(vault.balanceOf(address(feeRouter)), shares);
        _nextBlocks(_creditBlocks() + 1);
        uint256 usdcBefore = usdc.balanceOf(address(feeRouter));
        vm.prank(owner);
        uint256 id = feeRouter.redeemVaultShares(
            IOpenVaultCore(address(vault)), shares, 0, WITHDRAW_SLIPPAGE_BPS, new uint32[](0)
        );
        assertTrue(_processUntilPaid(vault, id, new uint32[](0), 3), "paid once HyperCore's USDC landed");
        assertEq(vault.balanceOf(address(feeRouter)), 0, "redeemed");
        assertApproxEqAbs(usdc.balanceOf(address(feeRouter)) - usdcBefore, fee, 1, "the fee, in USDC");
    }

    /// @notice The bound (audit H-1): a reduce-only perp order is not sized, so its fee is charged on at most the
    ///         order cap (`maxOrderNotionalBps` of the NAV). Under the cap it pays on its own notional; at or over it,
    ///         on the cap, whatever its size: the leader's share of the rate on the cap.
    function test_reduceOnlyOrder_feeOnAtMostTheOrderCap() public {
        _openHypeLong(vault, SZ);
        _nextBlocks(1);
        // Under the cap: the order's own notional (4 HYPE at 25 = 100 USD).
        (uint256 fee, uint256 shares) = _quote(vault, NOTIONAL, FEE_BPS);
        vm.expectEmit(true, false, false, true, address(vault));
        emit IOpenVault.PlatformTradeFeePaid(HYPE_PERP, NOTIONAL, fee, address(feeRouter), shares);
        _order(HLConstants.LIMIT_ORDER_TIF_IOC, true, 0);
        // Over the cap (ten times the NAV): the cap (the NAV does not move for a fee).
        uint64 huge = uint64(uint256(vault.netAssets()) * 10 * 1e10 / PX);
        uint256 cap = _cap(vault);
        (fee, shares) = _quote(vault, cap, FEE_BPS);
        vm.expectEmit(true, false, false, true, address(vault));
        emit IOpenVault.PlatformTradeFeePaid(HYPE_PERP, cap, fee, address(feeRouter), shares);
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, true, PX, huge, true, HLConstants.LIMIT_ORDER_TIF_IOC, 0);
        // The largest size the field holds: still the cap.
        assertEq(_cap(vault), cap, "the cap did not move: nothing left the vault");
        (fee, shares) = _quote(vault, cap, FEE_BPS);
        vm.expectEmit(true, false, false, true, address(vault));
        emit IOpenVault.PlatformTradeFeePaid(HYPE_PERP, cap, fee, address(feeRouter), shares);
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, true, PX, type(uint64).max, true, HLConstants.LIMIT_ORDER_TIF_IOC, 0);
    }

    /// @notice A sized order is already under the cap, so its fee is on its own notional: the bound changes nothing
    ///         for it. An order over the cap is refused, not charged.
    function test_sizedOrder_feeOnItsNotional_overTheCapRefused() public {
        uint256 nav = uint256(vault.netAssets());
        (uint256 fee, uint256 shares) = _quote(vault, NOTIONAL, FEE_BPS);
        vm.expectEmit(true, false, false, true, address(vault));
        emit IOpenVault.PlatformTradeFeePaid(HYPE_PERP, NOTIONAL, fee, address(feeRouter), shares);
        _order(HLConstants.LIMIT_ORDER_TIF_IOC, false, 0);
        uint64 over = uint64((nav * 5000 / 10_000 + 1e6) * 1e10 / PX);
        vm.prank(leader);
        vm.expectRevert();
        vault.placeOrder(HYPE_PERP, true, PX, over, false, HLConstants.LIMIT_ORDER_TIF_IOC, 0);
    }

    /// @notice The bound follows the vault's own order cap: a vault with a 100% cap is charged on up to its whole NAV,
    ///         one with the smallest cap on that; the leader pays their share of it.
    function test_bound_followsTheVaultsOrderCap() public {
        VaultParams memory params = _params(TradingMode.Strict);
        params.maxOrderNotionalBps = 10_000;
        OpenVault wide = _createVault(params);
        _deposit(wide, alice, 1000e6);
        _nextBlocks(_creditBlocks() + 1);
        uint256 nav = uint256(wide.netAssets());
        (uint256 fee, uint256 shares) = _quote(wide, nav, FEE_BPS);
        uint256 leaderBefore = wide.balanceOf(leader);
        vm.expectEmit(true, false, false, true, address(wide));
        emit IOpenVault.PlatformTradeFeePaid(HYPE_PERP, nav, fee, address(feeRouter), shares);
        vm.prank(leader);
        wide.placeOrder(HYPE_PERP, true, PX, type(uint64).max, true, HLConstants.LIMIT_ORDER_TIF_IOC, 0);
        assertEq(leaderBefore - wide.balanceOf(leader), shares, "the leader's share of the rate on the whole NAV");
        assertEq(uint256(wide.netAssets()), nav, "nothing off the NAV");
    }

    /// @notice A resting reduce-only order of any size pays nothing.
    function test_restingReduceOnlyOrder_paysNothing() public {
        Snap memory s0 = _snap(vault);
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, true, PX, type(uint64).max, true, HLConstants.LIMIT_ORDER_TIF_GTC, 9);
        Snap memory s1 = _snap(vault);
        _assertUnchangedForOthers(s0, s1);
        assertEq(s1.leader, s0.leader, "nothing moved");
    }

    /// @notice While the vault is worth nothing at the leaver's side (deposits and withdrawals revert `VaultInsolvent`
    ///         too) the fee cannot be priced: an opening order reverts `VaultInsolvent`, a closing one passes and pays
    ///         nothing. A long of half the vault with the mark three times the oracle: the gap the leaver's side takes
    ///         off is the whole NAV (the mark precompile is mocked: the simulator's account value does not move).
    function test_insolventAtTheLeaversSide_openingRefused_closingFree() public {
        _allowSpot(HYPE_SPOT);
        uint32[] memory markets = new uint32[](2);
        (markets[0], markets[1]) = (HYPE_PERP, HYPE_SPOT_ASSET);
        VaultParams memory params = _params(TradingMode.Strict);
        params.markets = markets;
        OpenVault v = _createVault(params);
        _deposit(v, alice, 1000e6);
        _nextBlocks(_creditBlocks() + 1);
        _openHypeLong(v, 40e8);
        vm.mockCall(HLConstants.MARK_PX_PRECOMPILE_ADDRESS, abi.encode(HYPE_PERP), abi.encode(HYPE_ORACLE_RAW * 3));
        (uint256 depositQuote, uint256 withdrawalQuote) = v.quotePrices();
        assertEq(depositQuote, 0);
        assertEq(withdrawalQuote, 0, "worth nothing at the leaver's side");
        vm.prank(alice);
        vm.expectRevert(IOpenVault.VaultInsolvent.selector);
        v.withdraw(1e18, 0, WITHDRAW_SLIPPAGE_BPS, new uint32[](0));

        // A spot buy may open: refused. A reduce-only perp order and a spot sell close: through, for nothing.
        vm.prank(leader);
        vm.expectRevert(IOpenVault.VaultInsolvent.selector);
        v.placeOrder(HYPE_SPOT_ASSET, true, PX, SZ, false, HLConstants.LIMIT_ORDER_TIF_IOC, 0);
        uint256 leaderBefore = v.balanceOf(leader);
        uint256 supply = v.totalSupply();
        vm.prank(leader);
        v.placeOrder(HYPE_PERP, true, PX, SZ, true, HLConstants.LIMIT_ORDER_TIF_IOC, 0);
        vm.prank(leader);
        v.placeOrder(HYPE_SPOT_ASSET, false, PX, SZ, false, HLConstants.LIMIT_ORDER_TIF_IOC, 0);
        assertEq(v.balanceOf(leader), leaderBefore, "closing orders: nothing moved");
        assertEq(v.totalSupply(), supply);
        vm.clearMockedCalls();
    }

    /// @notice An API vault's orders go through the Hyperliquid API, not `placeOrder`: nothing here applies to it.
    function test_agentVault_unaffected() public {
        OpenVault api = _createVault(TradingMode.Agent);
        vm.prank(leader);
        vm.expectRevert(IOpenVault.WrongMode.selector);
        api.placeOrder(HYPE_PERP, true, PX, SZ, false, HLConstants.LIMIT_ORDER_TIF_IOC, 0);
    }
}
