// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {Vm} from "forge-std/Vm.sol";

import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";
import {CoreSimulatorLib} from "@hyper-evm-lib/test/simulation/CoreSimulatorLib.sol";
import {HyperCore} from "@hyper-evm-lib/test/simulation/HyperCore.sol";

import {OpenVault} from "../src/OpenVault.sol";
import {VaultFactory} from "../src/VaultFactory.sol";
import {IOpenVault} from "../src/interfaces/IOpenVault.sol";
import {PlatformTunables, TradingMode, VaultParams} from "../src/types/VaultTypes.sol";
import {VaultTestBase} from "./utils/VaultTestBase.sol";

/// @notice The platform's trading fee on a strict vault's market orders, paid by the leader alone:
///         `tunables().platformTradeFeeBps` of a market order's notional (at most the order cap) × the leader's share
///         of the vault (their shares / supply), sent from the vault's HyperCore account to the platform's (the
///         builder's) in the same call as the order, off the NAV at once, with the leader's shares worth it burnt at
///         the share price, so the other holders' price does not move. Nothing on resting orders, on the vault's own
///         closes for a withdrawal or the stop; the cap; a change reaches existing vaults; an opening order the
///         leader's shares cannot cover is refused, a closing one pays nothing.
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
        // The platform's HyperCore account exists (an EOA with perp value, docs/DEPLOY.md): no activation fee is
        // charged to the vault on the first send.
        CoreSimulatorLib.forceAccountActivation(builder);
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
    ///      and the leader's shares burnt for it (worth the fee at the share price, rounded up).
    function _quote(OpenVault v, uint256 notional, uint16 bps) internal view returns (uint256 fee, uint256 burnt) {
        uint256 supply = v.totalSupply();
        fee = Math.mulDiv(notional * bps, v.balanceOf(leader), 10_000 * supply);
        burnt = fee == 0 ? 0 : Math.mulDiv(fee, supply, uint256(v.netAssets()), Math.Rounding.Ceil);
    }

    /// @dev The order cap: the most one order is charged on.
    function _cap(OpenVault v) internal view returns (uint256) {
        return uint256(v.netAssets()) * v.maxOrderNotionalBps() / 10_000;
    }

    function _value(OpenVault v, address holder) internal view returns (uint256) {
        return v.balanceOf(holder) * v.sharePrice() / v.PRICE_SCALE();
    }

    /// @dev The share price for everyone but the leader did not move: the same to the wei, or up by one where the
    ///      burn rounded against the leader.
    function _assertPriceKept(OpenVault v, uint256 before) internal view {
        uint256 after_ = v.sharePrice();
        assertGe(after_, before, "the share price never falls for a trading fee");
        assertLe(after_, before + 1, "the share price is the same to the wei (the rounding's wei aside)");
    }

    /// @dev The two actions a fee send is: perp -> spot for `fee`, then a spot send of it to `to`.
    function _classTransfer(uint256 fee) internal pure returns (bytes memory) {
        return _action(HLConstants.USD_CLASS_TRANSFER_ACTION, abi.encode(uint64(fee), false));
    }

    function _spotSend(address to, uint256 fee) internal pure returns (bytes memory) {
        return _action(HLConstants.SPOT_SEND_ACTION, abi.encode(to, uint64(0), uint64(fee * 100)));
    }

    /// @dev Spot sends `vault` sent to `to` in the recorded logs.
    function _sendsTo(Vm.Log[] memory logs, address vault_, address to) internal pure returns (uint256 n) {
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].topics[0] != RawAction.selector || address(uint160(uint256(logs[i].topics[1]))) != vault_) {
                continue;
            }
            bytes memory data = abi.decode(logs[i].data, (bytes));
            if (uint8(data[3]) != uint8(HLConstants.SPOT_SEND_ACTION)) continue;
            bytes memory args = new bytes(data.length - 4);
            for (uint256 j = 4; j < data.length; j++) {
                args[j - 4] = data[j];
            }
            (address dest,,) = abi.decode(args, (address, uint64, uint64));
            if (dest == to) n++;
        }
    }

    /// @notice A market order: the leader's share of the fee (about half here: the seed and Alice's deposit are
    ///         equal) is sent in the same call, off the NAV at once, and the leader's shares worth it are burnt. Alice's
    ///         price and value do not move, now or once HyperCore shows the money gone.
    function test_marketOrder_leaderPaysTheirShare_sentInTheSameCall() public {
        int256 navBefore = vault.netAssets();
        uint256 priceBefore = vault.sharePrice();
        uint256 aliceBefore = _value(vault, alice);
        uint256 leaderShares = vault.balanceOf(leader);
        uint256 supply = vault.totalSupply();
        uint64 builderSpot = hyperCore.readSpotBalance(builder, 0).total;
        (uint256 fee, uint256 burnt) = _quote(vault, NOTIONAL, FEE_BPS);
        assertApproxEqRel(fee, FULL_FEE / 2, 0.01e18, "the leader's share of the fee: about half");
        assertLt(fee, FULL_FEE, "less than a sized order's whole fee");

        vm.expectEmit(true, false, false, true, CORE_WRITER);
        emit RawAction(address(vault), _classTransfer(fee));
        vm.expectEmit(true, false, false, true, CORE_WRITER);
        emit RawAction(address(vault), _spotSend(builder, fee));
        vm.expectEmit(true, false, false, true, address(vault));
        emit IOpenVault.PlatformTradeFeePaid(HYPE_PERP, NOTIONAL, fee, builder, burnt);
        _order(HLConstants.LIMIT_ORDER_TIF_IOC, false, 0);

        // Off the NAV in this block already, before HyperCore has run the send; the leader's shares gone with it.
        assertEq(vault.netAssets(), navBefore - int256(fee), "the fee leaves the NAV at once");
        assertEq(vault.balanceOf(leader), leaderShares - burnt, "the leader's shares burnt");
        assertEq(vault.totalSupply(), supply - burnt, "out of the supply");
        _assertPriceKept(vault, priceBefore);
        assertGe(_value(vault, alice), aliceBefore, "Alice's value did not move");
        _nextBlocks(1);
        assertEq(hyperCore.readSpotBalance(builder, 0).total - builderSpot, fee * 100, "the platform got it");
        // Once the account shows it gone, it is not taken off twice (the position's own PnL aside: price unchanged).
        assertApproxEqAbs(vault.netAssets(), navBefore - int256(fee), 2, "counted once");
        _assertPriceKept(vault, priceBefore);
        assertGe(_value(vault, alice), aliceBefore, "Alice's value did not move once the send landed");
    }

    /// @notice Resting orders (Gtc, Alo) pay nothing: no send, no burn.
    function test_restingOrders_payNothing() public {
        uint256 supply = vault.totalSupply();
        int256 nav = vault.netAssets();
        vm.recordLogs();
        _order(HLConstants.LIMIT_ORDER_TIF_GTC, false, 1);
        _order(HLConstants.LIMIT_ORDER_TIF_ALO, false, 2);
        assertEq(_sendsTo(vm.getRecordedLogs(), address(vault), builder), 0, "resting orders: no fee");
        assertEq(vault.totalSupply(), supply, "no burn");
        assertEq(vault.netAssets(), nav, "nothing off the NAV");
    }

    function test_reduceOnlyMarketOrder_paysTheLeadersShare() public {
        _openHypeLong(vault, SZ);
        _nextBlocks(1);
        uint256 priceBefore = vault.sharePrice();
        (uint256 fee, uint256 burnt) = _quote(vault, NOTIONAL, FEE_BPS);
        vm.recordLogs();
        vm.expectEmit(true, false, false, true, address(vault));
        emit IOpenVault.PlatformTradeFeePaid(HYPE_PERP, NOTIONAL, fee, builder, burnt);
        _order(HLConstants.LIMIT_ORDER_TIF_IOC, true, 0);
        assertEq(_sendsTo(vm.getRecordedLogs(), address(vault), builder), 1);
        _assertPriceKept(vault, priceBefore);
    }

    /// @notice The fee follows the leader's share of the vault: a leader alone pays the whole fee of a sized order,
    ///         one with half the vault half of it, one with 1% a hundredth.
    function test_feeScalesWithTheLeadersShare() public {
        // 100%: the leader alone (the dead shares aside).
        OpenVault alone = _createVault(TradingMode.Strict);
        _nextBlocks(_creditBlocks() + 1);
        (uint256 fee100, uint256 burnt100) = _quote(alone, NOTIONAL, FEE_BPS);
        assertApproxEqAbs(fee100, FULL_FEE, 1, "alone: the whole fee");
        uint256 navAlone = uint256(alone.netAssets());
        vm.expectEmit(true, false, false, true, address(alone));
        emit IOpenVault.PlatformTradeFeePaid(HYPE_PERP, NOTIONAL, fee100, builder, burnt100);
        vm.prank(leader);
        alone.placeOrder(HYPE_PERP, true, PX, SZ, false, HLConstants.LIMIT_ORDER_TIF_IOC, 0);
        assertEq(navAlone - uint256(alone.netAssets()), fee100, "the whole fee off the NAV");

        // 50%: the setUp vault (Alice's deposit equals the seed).
        (uint256 fee50,) = _quote(vault, NOTIONAL, FEE_BPS);
        assertApproxEqRel(fee50, FULL_FEE / 2, 0.01e18, "half the vault: half the fee");

        // 1%: Alice holds 99 times the seed.
        OpenVault small = _createVault(TradingMode.Strict);
        _fund(alice, 99_000e6);
        _deposit(small, alice, 99_000e6);
        _nextBlocks(_creditBlocks() + 1);
        (uint256 fee1, uint256 burnt1) = _quote(small, NOTIONAL, FEE_BPS);
        assertApproxEqRel(fee1, FULL_FEE / 100, 0.02e18, "1% of the vault: 1% of the fee");
        uint256 priceBefore = small.sharePrice();
        uint256 aliceBefore = _value(small, alice);
        vm.expectEmit(true, false, false, true, address(small));
        emit IOpenVault.PlatformTradeFeePaid(HYPE_PERP, NOTIONAL, fee1, builder, burnt1);
        vm.prank(leader);
        small.placeOrder(HYPE_PERP, true, PX, SZ, false, HLConstants.LIMIT_ORDER_TIF_IOC, 0);
        _assertPriceKept(small, priceBefore);
        assertGe(_value(small, alice), aliceBefore, "Alice, with 99% of the vault, pays nothing");
    }

    /// @notice Rounding: the shares burnt are the fee's worth at the share price rounded up, so the leader pays the fee
    ///         and at most one unit more; the other holders' price is the same to the wei or a wei higher.
    function test_rounding_againstTheLeader_neverTheHolders() public {
        for (uint256 i = 0; i < 5; i++) {
            uint64 sz = uint64((i + 1) * 1.37e8);
            uint256 notional = uint256(sz) * PX / 1e10;
            uint256 nav = uint256(vault.netAssets());
            uint256 supply = vault.totalSupply();
            uint256 priceBefore = vault.sharePrice();
            uint256 leaderBefore = vault.balanceOf(leader);
            (uint256 fee, uint256 burnt) = _quote(vault, notional, FEE_BPS);
            assertEq(burnt, Math.mulDiv(fee, supply, nav, Math.Rounding.Ceil), "ceil(fee x supply / nav)");
            vm.prank(leader);
            vault.placeOrder(HYPE_PERP, true, PX, sz, false, HLConstants.LIMIT_ORDER_TIF_IOC, 0);
            assertEq(leaderBefore - vault.balanceOf(leader), burnt, "burnt exactly");
            uint256 worth = Math.mulDiv(burnt, priceBefore, vault.PRICE_SCALE());
            assertGe(worth + 1, fee, "the shares burnt are worth the fee");
            assertLe(worth, fee + 1, "and at most a unit more");
            _assertPriceKept(vault, priceBefore);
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
        int256 nav = vault.netAssets();
        uint256 supply = vault.totalSupply();
        vm.recordLogs();
        _order(HLConstants.LIMIT_ORDER_TIF_IOC, true, 0);
        _order(HLConstants.LIMIT_ORDER_TIF_IOC, false, 0);
        assertEq(_sendsTo(vm.getRecordedLogs(), address(vault), builder), 0, "no leader shares: no fee");
        assertEq(vault.netAssets(), nav, "nothing off the NAV");
        assertEq(vault.totalSupply(), supply, "nothing burnt");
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

    /// @dev The leader's shares above the floor: (held - b) x BPS >= (supply - b) x minBps.
    function _free(OpenVault v) internal view returns (uint256) {
        uint256 held = v.balanceOf(leader);
        uint256 floor_ = v.totalSupply() * v.minLeaderShareBps();
        return held * 10_000 > floor_ ? (held * 10_000 - floor_) / (10_000 - v.minLeaderShareBps()) : 0;
    }

    /// @notice A vault with a minimum leader share: a market order that may open and whose fee would burn the leader
    ///         under it reverts `LeaderStakeTooLow`; the same order reduce-only passes with a fee of 0, as does a spot
    ///         sell. Closing is never blocked by the fee.
    function test_minimumLeaderShare_openingRefused_closingFree() public {
        _setTradeFee(10);
        // The leader a hair over half of a vault whose floor is half: about 0.10 USDC of their 1000 may go.
        OpenVault v = _flooredVault(new uint32[](0), 1e17);
        uint256 free = _free(v);
        assertGt(free, 0);
        assertLt(free, 2e17, "a fifth of a share free at most");
        uint64 big = uint64(_cap(v) * 1e10 / PX); // at the order cap: fee 10 bps x 1000 x 50% = 0.5 USDC
        (uint256 fee, uint256 burnt) = _quote(v, uint256(big) * PX / 1e10, 10);
        assertGt(burnt, free, "the fee's shares are more than may go");
        vm.prank(leader);
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.LeaderStakeTooLow.selector, burnt, free));
        v.placeOrder(HYPE_PERP, true, PX, big, false, HLConstants.LIMIT_ORDER_TIF_IOC, 0);

        uint256 supply = v.totalSupply();
        int256 nav = v.netAssets();
        vm.recordLogs();
        vm.prank(leader);
        v.placeOrder(HYPE_PERP, true, PX, big, true, HLConstants.LIMIT_ORDER_TIF_IOC, 0);
        assertEq(_sendsTo(vm.getRecordedLogs(), address(v), builder), 0, "reduce-only: passes, pays nothing");
        assertEq(v.totalSupply(), supply, "nothing burnt");
        assertEq(v.netAssets(), nav, "nothing off the NAV");
        assertGt(fee, 0);

        // A smaller opening order, whose shares fit above the floor, pays as usual.
        (fee, burnt) = _quote(v, NOTIONAL, 10);
        assertLe(burnt, _free(v));
        vm.expectEmit(true, false, false, true, address(v));
        emit IOpenVault.PlatformTradeFeePaid(HYPE_PERP, NOTIONAL, fee, builder, burnt);
        vm.prank(leader);
        v.placeOrder(HYPE_PERP, true, PX, SZ, false, HLConstants.LIMIT_ORDER_TIF_IOC, 0);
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
        uint256 supply = v.totalSupply();
        vm.prank(leader);
        v.placeOrder(HYPE_SPOT_ASSET, false, PX, big, false, HLConstants.LIMIT_ORDER_TIF_IOC, 0);
        assertEq(v.totalSupply(), supply, "a spot sell at the floor: passes, nothing burnt");
    }

    /// @notice The leader's own deposit locks their shares for the vault's lock-up, as anyone's; the fee's burn passes
    ///         the lock (the fee is not the leader cashing out), while their withdrawal still waits.
    function test_leaderLockup_feeStillBurns_withdrawalStillLocked() public {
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
        (uint256 fee, uint256 burnt) = _quote(v, NOTIONAL, FEE_BPS);
        assertGt(fee, 0);
        vm.prank(leader);
        v.placeOrder(HYPE_PERP, true, PX, SZ, false, HLConstants.LIMIT_ORDER_TIF_IOC, 0);
        assertEq(leaderBefore - v.balanceOf(leader), burnt, "burnt through the lock");
        uint64 until = v.lockedUntil(leader);
        vm.prank(leader);
        vm.expectRevert(abi.encodeWithSelector(IOpenVault.SharesLocked.selector, until));
        v.withdraw(1e18, 0, new uint32[](0));
    }

    function test_rateZero_orNoBuilder_sendsNothing() public {
        _setTradeFee(0);
        uint256 supply = vault.totalSupply();
        vm.recordLogs();
        _order(HLConstants.LIMIT_ORDER_TIF_IOC, false, 0);
        assertEq(_sendsTo(vm.getRecordedLogs(), address(vault), builder), 0, "rate 0");
        assertEq(vault.totalSupply(), supply, "rate 0: nothing burnt");

        // A vault without a platform builder has nobody to pay.
        vm.prank(owner);
        factory.setBuilder(address(0), 0);
        OpenVault plain = _createVault(TradingMode.Strict);
        _setTradeFee(FEE_BPS);
        supply = plain.totalSupply();
        vm.recordLogs();
        vm.prank(leader);
        plain.placeOrder(HYPE_PERP, true, PX, SZ, false, HLConstants.LIMIT_ORDER_TIF_IOC, 0);
        assertEq(_sendsTo(vm.getRecordedLogs(), address(plain), builder), 0, "no builder: nothing sent");
        assertEq(plain.totalSupply(), supply, "no builder: nothing burnt");
    }

    /// @notice A change of the tunable reaches a vault created before it, from its next order.
    function test_rateChange_reachesExistingVaults() public {
        _setTradeFee(10);
        (uint256 fee, uint256 burnt) = _quote(vault, NOTIONAL, 10);
        vm.expectEmit(true, false, false, true, address(vault));
        emit IOpenVault.PlatformTradeFeePaid(HYPE_PERP, NOTIONAL, fee, builder, burnt);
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
    ///         the same account, with no send to the platform and no burn.
    function test_closesForAWithdrawalAndTheStop_payNoFee() public {
        _openHypeLong(vault, 20e8);
        _nextBlocks(1);
        uint256 leaderShares = vault.balanceOf(leader);
        uint256 shares = vault.balanceOf(alice);
        vm.recordLogs();
        vm.prank(alice);
        vault.withdraw(shares, 0, new uint32[](0));
        assertEq(_sendsTo(vm.getRecordedLogs(), address(vault), builder), 0, "a withdrawal's closes: no fee");
        _nextBlocks(1);
        vm.recordLogs();
        _stop(vault);
        assertEq(_sendsTo(vm.getRecordedLogs(), address(vault), builder), 0, "the stop's closes: no fee");
        assertEq(vault.balanceOf(leader), leaderShares, "the leader's shares untouched");
    }

    /// @notice HyperCore refuses the send (silent to the EVM, knowledge W6): the platform gets nothing and the fee,
    ///         taken off the NAV in the order's block, is back in it the next block, when the account shows it
    ///         stayed. The leader's shares are burnt all the same: the fee stays in the vault for every holder.
    function test_refusedSend_platformGetsNothing_navComesBack() public {
        int256 navBefore = vault.netAssets();
        uint256 priceBefore = vault.sharePrice();
        uint64 builderSpot = hyperCore.readSpotBalance(builder, 0).total;
        (uint256 fee, uint256 burnt) = _quote(vault, NOTIONAL, FEE_BPS);
        // Every spot send from the vault fails on HyperCore (the simulator runs each queued action on its own and
        // goes on after a failed one, as HyperCore does).
        vm.mockCallRevert(
            address(hyperCore),
            abi.encodeWithSelector(
                HyperCore.executeRawAction.selector, address(vault), uint24(HLConstants.SPOT_SEND_ACTION)
            ),
            "refused"
        );
        uint256 leaderBefore = vault.balanceOf(leader);
        _order(HLConstants.LIMIT_ORDER_TIF_IOC, false, 0);
        assertEq(vault.netAssets(), navBefore - int256(fee), "off the NAV in the order's block");
        assertEq(leaderBefore - vault.balanceOf(leader), burnt, "burnt");
        _nextBlocks(1);
        vm.clearMockedCalls();
        assertEq(hyperCore.readSpotBalance(builder, 0).total, builderSpot, "the platform got nothing");
        assertApproxEqAbs(vault.netAssets(), navBefore, 2, "the fee stayed with the vault");
        assertGe(vault.sharePrice(), priceBefore, "for every holder");
    }

    /// @notice The bound (audit H-1): a reduce-only perp order is not sized, so its fee is charged on at most the
    ///         order cap (`maxOrderNotionalBps` of the NAV). Under the cap it pays on its own notional; at or over it,
    ///         on the cap, whatever its size: the leader's share of the rate on the cap.
    function test_reduceOnlyOrder_feeOnAtMostTheOrderCap() public {
        _openHypeLong(vault, SZ);
        _nextBlocks(1);
        // Under the cap: the order's own notional (4 HYPE at 25 = 100 USD).
        (uint256 fee, uint256 burnt) = _quote(vault, NOTIONAL, FEE_BPS);
        vm.expectEmit(true, false, false, true, address(vault));
        emit IOpenVault.PlatformTradeFeePaid(HYPE_PERP, NOTIONAL, fee, builder, burnt);
        _order(HLConstants.LIMIT_ORDER_TIF_IOC, true, 0);
        // Over the cap (ten times the NAV): the cap, of the NAV as it stands after the first fee.
        uint64 huge = uint64(uint256(vault.netAssets()) * 10 * 1e10 / PX);
        uint256 cap = _cap(vault);
        (fee, burnt) = _quote(vault, cap, FEE_BPS);
        vm.expectEmit(true, false, false, true, address(vault));
        emit IOpenVault.PlatformTradeFeePaid(HYPE_PERP, cap, fee, builder, burnt);
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, true, PX, huge, true, HLConstants.LIMIT_ORDER_TIF_IOC, 0);
        // The largest size the field holds: still the cap.
        cap = _cap(vault);
        (fee, burnt) = _quote(vault, cap, FEE_BPS);
        vm.expectEmit(true, false, false, true, address(vault));
        emit IOpenVault.PlatformTradeFeePaid(HYPE_PERP, cap, fee, builder, burnt);
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, true, PX, type(uint64).max, true, HLConstants.LIMIT_ORDER_TIF_IOC, 0);
    }

    /// @notice A sized order is already under the cap, so its fee is on its own notional: the bound changes nothing
    ///         for it. An order over the cap is refused, not charged.
    function test_sizedOrder_feeOnItsNotional_overTheCapRefused() public {
        uint256 nav = uint256(vault.netAssets());
        (uint256 fee, uint256 burnt) = _quote(vault, NOTIONAL, FEE_BPS);
        vm.expectEmit(true, false, false, true, address(vault));
        emit IOpenVault.PlatformTradeFeePaid(HYPE_PERP, NOTIONAL, fee, builder, burnt);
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
        (uint256 fee, uint256 burnt) = _quote(wide, nav, FEE_BPS);
        vm.expectEmit(true, false, false, true, address(wide));
        emit IOpenVault.PlatformTradeFeePaid(HYPE_PERP, nav, fee, builder, burnt);
        vm.prank(leader);
        wide.placeOrder(HYPE_PERP, true, PX, type(uint64).max, true, HLConstants.LIMIT_ORDER_TIF_IOC, 0);
        assertEq(nav - uint256(wide.netAssets()), fee, "the leader's share of the rate on the whole NAV");
    }

    /// @notice A resting reduce-only order of any size pays nothing.
    function test_restingReduceOnlyOrder_paysNothing() public {
        uint256 nav = uint256(vault.netAssets());
        uint256 supply = vault.totalSupply();
        vm.prank(leader);
        vault.placeOrder(HYPE_PERP, true, PX, type(uint64).max, true, HLConstants.LIMIT_ORDER_TIF_GTC, 9);
        assertEq(uint256(vault.netAssets()), nav, "nothing off the NAV");
        assertEq(vault.totalSupply(), supply, "nothing burnt");
    }

    /// @notice The amounts HyperCore takes are uint64 (spot USDC with 8 decimals): the fee is bounded by the order cap
    ///         (at most the NAV per order) and the rate cap, so the cast cannot truncate for any vault HyperCore can
    ///         hold; past the bound the library reverts (SafeCast) instead of sending a wrong amount.
    function test_feeAmounts_fitUint64() public pure {
        // A 0.1% fee on an order of 2^64 / 100 USDC units (about 1.8e11 USDC) is the first that would not fit.
        uint256 maxNotional = (uint256(type(uint64).max) / 100) * 10_000 / 10;
        assertGt(maxNotional, 1e11 * 1e6, "orders up to 1e11 USDC fit; the simulator's balances are far below");
    }

    /// @notice An API vault's orders go through the Hyperliquid API, not `placeOrder`: nothing here applies to it.
    function test_agentVault_unaffected() public {
        OpenVault api = _createVault(TradingMode.Agent);
        vm.prank(leader);
        vm.expectRevert(IOpenVault.WrongMode.selector);
        api.placeOrder(HYPE_PERP, true, PX, SZ, false, HLConstants.LIMIT_ORDER_TIF_IOC, 0);
    }
}
