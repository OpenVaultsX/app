// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";

import {VaultFactory} from "../../src/VaultFactory.sol";
import {IOpenVault} from "../../src/interfaces/IOpenVault.sol";
import {IReferralRouter} from "../../src/interfaces/IReferralRouter.sol";
import {BPS, PRICE_SCALE, SPOT_ASSET_OFFSET} from "../../src/types/Constants.sol";
import {AssetState, PlatformTunables, TrackedSpot} from "../../src/types/VaultTypes.sol";
import {StrictRandomChecks} from "./StrictRandomChecks.sol";

/// @notice Layer 3 of the strict random handler (see StrictRandomGhost): the actions the campaign fuzzes, the orders
///         of the leader, the key and outsiders, and the liveness drive that pays everyone at the end.
abstract contract StrictRandomActions is StrictRandomChecks {
    /*//////////////////////////////////////////////////////////////
                                 Actions
    //////////////////////////////////////////////////////////////*/

    /// @notice A depositor (or the leader) deposits a random amount; sometimes with the quoted maxPrice.
    /// @notice A holder takes a referral code: through the router (no vault call) or with a deposit, a third of the
    ///         time a code nobody owns (the deposit must revert; the router keeps the first referrer either way).
    function referral(uint256 who, uint256 codeSeed, uint256 amount) external {
        if (referralCodes.length == 0) return;
        address actor = _holder(who);
        bytes32 code =
            codeSeed % 3 == 0 ? bytes32("nobody-owns-this") : referralCodes[(codeSeed / 3) % referralCodes.length];
        IReferralRouter router = IReferralRouter(vault.referralRouter());
        address before = router.referrerOf(actor);
        if (codeSeed % 2 == 0) {
            vm.prank(actor);
            try router.setReferrer(code) {} catch {}
        } else {
            _begin();
            amount = bound(amount, 1e6, 20_000e6);
            _fundUser(actor, amount);
            _call(
                K_DEPOSIT,
                actor,
                abi.encodeWithSignature("deposit(uint256,uint256,bytes32)", amount, type(uint256).max, code)
            );
            _end();
        }
        address after_ = router.referrerOf(actor);
        // The router answers a binding only while it lasts: an active one never changes, an expired one may.
        if (before != address(0) && after_ != before) _fail("a referrer changed once set");
        if (before == address(0) && after_ != address(0) && router.codeOwner(code) != after_) {
            _fail("a referrer set from a code nobody owns");
        }
    }

    /// @notice Codes the `referral` action may pass (registered by the test's setUp).
    function setReferralCodes(bytes32[] calldata codes) external {
        referralCodes = codes;
    }

    bytes32[] internal referralCodes;

    function deposit(uint256 who, uint256 amount, uint256 flags) external {
        _begin();
        address actor = _holder(who);
        amount = bound(amount, 1e6, 20_000e6);
        _fundUser(actor, amount);
        uint256 maxPrice = type(uint256).max;
        if (flags % 3 == 0) {
            try vault.quotePrices() returns (uint256 d, uint256) {
                if (d != 0) maxPrice = d;
            } catch {}
        }
        _call(K_DEPOSIT, actor, abi.encodeWithSignature("deposit(uint256,uint256)", amount, maxPrice));
        if (flags % 2 == 0) _advance(1);
        _end();
    }

    /// @notice A holder withdraws part or all of their shares (minAssets 0). The closing band is the market's
    ///         (`VaultFactory.closeBps`), not the leaver's.
    function withdraw(uint256 who, uint256 fractionBps, uint256 flags) external {
        _begin();
        address actor = _holder(who);
        uint256 balance = vault.balanceOf(actor);
        if (balance > 0) {
            uint256 shares = flags % 4 == 0 ? balance : Math.max(1, balance * bound(fractionBps, 1, BPS) / BPS);
            _call(K_WITHDRAW, actor, abi.encodeCall(vault.withdraw, (shares, 0, new uint32[](0))));
        }
        if (flags % 2 == 0) _advance(1);
        _end();
    }

    /// @notice Anyone processes a random withdrawal id: someone else's, a paid one, or one that does not exist. While
    ///         the queue is short and a round is due, the call must send one (I8: no shortfall waits on a caller who
    ///         never comes).
    function process(uint256 idSeed, uint256 callerSeed) external {
        _begin();
        uint256 id = _pickId(idSeed);
        (bool ok,) =
            _call(K_PROCESS, _anyone(callerSeed), abi.encodeCall(vault.processWithdrawal, (id, new uint32[](0))));
        if (ok) _checkProcessed();
        if (callerSeed % 2 == 0) _advance(1);
        _end();
    }

    /// @dev After a successful `processWithdrawal`: when a round was due before the call (`c.roundDue`, set by `_pre`)
    ///      with the queue short then (`c.shortBefore`: the contract decides a round at its pricing, before its
    ///      payments; a payment can leave the rest short by at most the paid part's charge, which raised the price of
    ///      the shares left, and the next call sends the round at once since none went out) and the queue is still
    ///      short of what HyperEVM and HyperCore's free USDC can pay, with something on HyperCore to close, the call
    ///      must have sent a round or a chunk of one.
    function _checkProcessed() internal {
        if (vault.emergency() || !c.roundDue || !c.shortBefore || c.reduced) return;
        if (vault.queueNeed() <= _cash() + _coreFree()) return;
        if (_nav() <= 0 || core.hlSummary(0, address(vault)).accountValue <= 0) return;
        _fail("the queue is short and a due round was not sent");
    }

    /// @notice The leader or the trading key (sometimes an outsider, which must fail) places a random order: any listed
    ///         market (sometimes an unlisted one), either side, inside or outside the band, IOC / GTC / ALO, opening or
    ///         reduce-only, with a fresh client id (sometimes a reused one or none).
    function placeOrder(uint256 seed, uint256 pxSeed, uint256 szSeed) external {
        _begin();
        _order(seed, pxSeed, szSeed);
        if (seed % 3 != 0) _advance(1);
        _end();
    }

    /// @notice The fee drain attempt (audit H-1, found twice): the leader or the trading key sends a reduce-only perp
    ///         order of a size far past any position (HyperCore clamps it to the position or drops it) at a price
    ///         inside the band on the passive side, as an IOC or at rest (never charged), or the churn: an opening IOC
    ///         at the order cap that never fills. Before the fix one such order sent nearly the whole vault away as
    ///         its fee; `_send` checks every order's fee against the leader's share of a sized order's bound, that
    ///         the leader alone paid it (their shares burnt, the price for everyone else not down) and that a
    ///         closing order is never refused for it.
    function feeDrainAttempt(uint256 seed, uint256 szSeed) external {
        _begin();
        Ord memory o;
        o.asset = perps[seed % perps.length];
        o.isBuy = (seed >> 8) % 2 == 0;
        o.reduceOnly = (seed >> 10) % 4 != 0;
        o.tif = (seed >> 9) % 3 == 0 ? HLConstants.LIMIT_ORDER_TIF_GTC : HLConstants.LIMIT_ORDER_TIF_IOC;
        o.px = _limitNear(o.asset, !o.isBuy, bound(seed >> 12, 10, 90));
        if (o.reduceOnly) {
            // From about a thousand times the NAV to the largest size the field holds (sz × px fits uint256).
            o.sz = uint64(bound(szSeed, 2e16, type(uint64).max));
        } else {
            // The churn: an opening order at the cap (a little under it: the band moved the price), on the passive side.
            int256 nav = _nav();
            uint256 cap = nav > 0 ? uint256(nav) * vault.maxOrderNotionalBps() / BPS : 0;
            o.sz = uint64(cap * 99 / 100 * 1e10 / o.px);
        }
        if (o.tif != HLConstants.LIMIT_ORDER_TIF_IOC) o.cloid = nextCloid++;
        _send((seed >> 4) % 2 == 0 ? leader : trader, o);
        feeDrainAttempts++;
        _end();
    }

    /// @notice The leader opens small positions on several random perps at once (keeps more than CLOSES_PER_CALL open).
    function openMany(uint256 seed, uint256 count) external {
        _begin();
        count = bound(count, 2, 9);
        for (uint256 i = 0; i < count; i++) {
            uint256 s = uint256(keccak256(abi.encode(seed, i)));
            uint32 perp = perps[s % perps.length];
            bool isBuy = (s >> 8) % 2 == 0;
            uint64 px = _limitNear(perp, isBuy, 90);
            uint64 sz = uint64(bound(s >> 16, 1, 8)) * 1e8;
            _send(leader, Ord(perp, isBuy, px, sz, false, HLConstants.LIMIT_ORDER_TIF_IOC, 0));
        }
        _advance(1);
        _end();
    }

    /// @notice The leader cancels one of its client ids, early (before the release floors) or late.
    function cancelOrder(uint256 seed, uint256 waitSeed) external {
        _begin();
        if (cloids.length > 0) {
            uint128 cloid = cloids[seed % cloids.length];
            if (waitSeed % 3 == 0) {
                _queueWarp(31);
                _advance(31);
            }
            CloidGhost storage g = cg[cloid];
            (uint64 placedBlock, uint64 placedAt) = vault.cloidPlaced(cloid);
            bool release = g.counted && block.number >= placedBlock + vault.PRUNE_FLOOR_BLOCKS()
                && block.timestamp >= placedAt + vault.CANCEL_RELEASE_SECONDS();
            uint32 named = perps[(seed >> 8) % perps.length];
            (bool ok,) =
                _call(K_CANCEL, waitSeed % 2 == 0 ? leader : trader, abi.encodeCall(vault.cancelOrder, (named, cloid)));
            if (ok && release) {
                _uncount(cloid);
                cancelsReleased++;
            }
            if (!ok && waitSeed % 2 == 0) _fail("cancelOrder by the leader refused");
        }
        _advance(1);
        _end();
    }

    /// @notice Spot trading: the leader moves USDC to spot and buys, or sells, a listed token (IOC or resting).
    function spotTrade(uint256 seed, uint256 amount) external {
        _begin();
        uint32 asset = spotAssets[seed % spotAssets.length];
        address who = seed % 5 == 0 ? trader : leader;
        if ((seed >> 4) % 3 == 0) {
            uint64 usd = uint64(bound(amount, 20e6, 2000e6));
            _call(K_OTHER, who, abi.encodeCall(vault.moveUsdc, (usd, false)));
            _advance(1);
        }
        bool isBuy = (seed >> 8) % 3 != 0;
        uint32 perp = spotOraclePerp[asset];
        uint64 px = _limitNear(perp, isBuy, (seed >> 12) % 4 == 0 ? 50 : 95);
        uint64 sz = uint64(bound(amount, 1, 40)) * 1e8;
        if (!isBuy) {
            uint64 bal = core.readSpotBalance(address(vault), spotToken[asset]).total;
            sz = uint64(Math.min(sz, bal / 1e6 * 1e6));
            if (sz == 0) sz = 1e8;
        }
        uint8 tif = (seed >> 16) % 3 == 0 ? HLConstants.LIMIT_ORDER_TIF_GTC : HLConstants.LIMIT_ORDER_TIF_IOC;
        uint128 cloid = tif == HLConstants.LIMIT_ORDER_TIF_IOC ? 0 : nextCloid++;
        _send(who, Ord(asset, isBuy, px, sz, false, tif, cloid));
        _advance(1);
        _end();
    }

    /// @notice Anyone prunes or reactivates a random listed (or unlisted) asset.
    function pruneOrReactivate(uint256 seed, uint256 callerSeed) external {
        _begin();
        uint32 asset = _pickAsset(seed);
        address who = _anyone(callerSeed);
        if (seed % 3 == 0) {
            // Mostly something that holds a balance or position outside the walks, if there is one.
            if (seed % 2 == 0) asset = _someHidden(asset);
            (bool ok,) = _call(K_REACTIVATE, who, abi.encodeCall(vault.reactivate, (asset)));
            if (ok) reactivations++;
        } else {
            // Mostly an active asset, often after the prune window (30 blocks).
            if (seed % 2 == 0) asset = _someActive(asset, seed);
            if (seed % 5 < 2) _advance(31);
            (bool ok,) = _call(K_PRUNE, who, abi.encodeCall(vault.prune, (asset)));
            if (ok) {
                prunes++;
                _checkPruned(asset);
            }
        }
        _end();
    }

    /// @notice Oracle and mark move at the next block: one market or all, small or large, either way; the mark
    ///         sometimes off the oracle. Prices stay within 8% of the start, so the vault (at most 2x) is never
    ///         liquidated.
    function moveOracle(uint256 seed, uint256 magnitude) external {
        _begin();
        bool all = seed % 3 == 0;
        bool large = magnitude % 4 == 0;
        uint256 move = large ? bound(magnitude >> 2, 100, 600) : bound(magnitude >> 2, 1, 60);
        bool up = (seed >> 2) % 2 == 0;
        for (uint256 i = 0; i < perps.length; i++) {
            uint32 perp = perps[i];
            if (!all && perp != perps[(seed >> 4) % perps.length]) continue;
            uint256 o = oracle.px(perp);
            o = up ? o * (BPS + move) / BPS : o * (BPS - move) / BPS;
            o = Math.min(Math.max(o, uint256(BASE_PX) * 92 / 100), uint256(BASE_PX) * 108 / 100);
            uint256 skew = (seed >> 8) % 3 == 0 ? bound(uint256(keccak256(abi.encode(seed, i))), 0, 150) : 0;
            uint256 m = (seed >> 10) % 2 == 0 ? o * (BPS + skew) / BPS : o * (BPS - skew) / BPS;
            nextOracle[perp] = uint64(o);
            nextMark[perp] = uint64(m);
        }
        pendingPrices = true;
        _advance(1);
        _end();
    }

    /// @notice Blocks pass (1 to 40).
    function advance(uint256 blocks) external {
        _begin();
        _advance(bound(blocks, 1, 40));
        _end();
    }

    /// @notice Time jumps at the next block: seconds, minutes, hours, to just before or after an hour, or a day.
    function warp(uint256 seed) external {
        _begin();
        uint256 pick = seed % 6;
        uint256 dt;
        if (pick == 0) dt = bound(seed >> 3, 1, 60);
        else if (pick == 1) dt = bound(seed >> 3, 60, 1 hours);
        else if (pick == 2) dt = bound(seed >> 3, 1 hours, 6 hours);
        else if (pick == 3) dt = (2 hours - block.timestamp % 1 hours - bound(seed >> 3, 1, 40)) % 1 hours + 1;
        else if (pick == 4) dt = 1 hours - block.timestamp % 1 hours + bound(seed >> 3, 0, 5);
        else dt = (seed >> 3) % 4 == 0 ? 1 days + 1 : bound(seed >> 3, 10 minutes, 3 hours);
        _queueWarp(dt);
        _advance(1);
        _end();
    }

    /// @notice An outsider sends USDC (spot or perp) or a token (listed or not) to the vault's HyperCore account.
    function donate(uint256 seed, uint256 amount) external {
        _begin();
        pendingDonationKind = uint8(seed % 4);
        pendingDonation = int256(bound(amount, 1e6, 500e6));
        pendingDonationToken = pendingDonationKind >= 2
            ? (seed % 9 == 0 ? 399 : spotToken[spotAssets[(seed >> 4) % spotAssets.length]])
            : 0;
        _advance(1);
        _end();
    }

    /// @notice The factory owner changes the platform tunables, each within its bounds.
    function setTunables(uint256 seed) external {
        _begin();
        PlatformTunables memory t = factory.tunables();
        uint256 pick = seed % 6;
        uint256 v = seed >> 3;
        if (pick == 0) t.minWithdrawal = uint32(bound(v, 1e6, 100e6));
        else if (pick == 1) t.takerFeeBps = uint16(bound(v, 0, 20));
        else if (pick == 2) t.maxTraderTtl = uint32(bound(v, 1 days, 180 days));
        else if (pick == 3) t.coreCreditBlocks = uint16(bound(v, 5, 60));
        else if (pick == 4) t.platformTradeFeeBps = uint16(bound(v, 0, 10));
        else t.closeBps = uint16(bound(v, 10, 500));
        vm.prank(platformOwner);
        try factory.setTunables(t) {}
        catch {
            _fail("in-bounds tunables refused");
        }
        _end();
    }

    /// @notice The factory owner changes the builder (rate within its cap); anyone or the leader re-approves.
    function builder(uint256 seed) external {
        _begin();
        if (seed % 2 == 0) {
            vm.prank(platformOwner);
            try factory.setBuilder(address(uint160(0xB0B0 + seed % 3)), uint64(bound(seed >> 4, 0, 100))) {} catch {}
        }
        (address b0, uint64 r0) = (vault.builder(), vault.builderMaxFeeRate());
        address who = (seed >> 2) % 3 == 0 ? leader : _anyone(seed >> 6);
        (bool ok,) = _call(K_OTHER, who, abi.encodeCall(vault.approveBuilder, ()));
        if (ok && who != leader && vault.builderMaxFeeRate() > r0 && b0 != address(0)) {
            _fail("an outsider raised the builder fee rate");
        }
        _end();
    }

    /// @notice The leader stops the vault (rarely), or someone else tries the drawdown or overdue stop.
    function stopAttempt(uint256 seed, uint256 idSeed) external {
        _begin();
        if (!vault.emergency()) {
            bool leaderStops = uint256(keccak256(abi.encode(seed, block.number))) % 40 == 0;
            address who = leaderStops ? leader : _anyone(seed);
            if (who == leader && !leaderStops) who = outsiders[0];
            (bool ok,) = _call(
                K_STOP,
                who,
                abi.encodeCall(
                    vault.triggerEmergency, (_pickId(idSeed), _someListedPerps(seed), new uint32[](0), new uint64[](0))
                )
            );
            if (ok && vault.emergency()) stops++;
        }
        _advance(1);
        _end();
    }

    /// @notice Anyone takes an emergency closing step (naming some listed perps), at a random time.
    function emergencyClose(uint256 seed) external {
        _begin();
        if (seed % 2 == 0) {
            _queueWarp(bound(seed >> 1, 1, 90));
            _advance(1);
        }
        _call(K_ECLOSE, _anyone(seed >> 8), abi.encodeCall(vault.emergencyClose, (_someListedPerps(seed))));
        _advance(1);
        _end();
    }

    /// @notice Anyone runs the distribution after a stop (a random batch).
    function distribute(uint256 seed) external {
        _begin();
        (bool ok, bytes memory ret) =
            _call(K_DISTRIBUTE, _anyone(seed), abi.encodeCall(vault.distribute, (bound(seed >> 8, 1, 10))));
        if (vault.emergency()) _checkDustBlock(ok, ret);
        _advance(1);
        _end();
    }

    /// @notice HyperCore misbehaves for a while: orders run late (within or beyond `coreCreditBlocks`), one action kind
    ///         is refused (USD class transfers, spot sends, orders), cancels by client id are ignored; or it heals.
    function chaos(uint256 seed) external {
        _begin();
        uint256[5] memory delays = [uint256(0), 0, 3, 8, MAX_CHAOS_DELAY];
        uint24[5] memory kinds = [
            uint24(0),
            0,
            HLConstants.USD_CLASS_TRANSFER_ACTION,
            HLConstants.SPOT_SEND_ACTION,
            HLConstants.LIMIT_ORDER_ACTION
        ];
        writer.setChaos(delays[seed % 5], kinds[(seed >> 4) % 5], (seed >> 8) % 3 == 0);
        _end();
    }

    /*//////////////////////////////////////////////////////////////
                         Orders (leader / key / outsiders)
    //////////////////////////////////////////////////////////////*/

    function _order(uint256 seed, uint256 pxSeed, uint256 szSeed) internal {
        uint256 who = seed % 10;
        address sender = who < 6 ? leader : who < 9 ? trader : _outsider(seed >> 4);
        Ord memory o;
        uint256 pick = (seed >> 8) % 20;
        o.asset = pick == 19
            ? 151 + 900
            : pick >= 16 ? spotAssets[pick % spotAssets.length] : perps[(seed >> 16) % perps.length];
        o.isBuy = (seed >> 24) % 2 == 0;
        o.reduceOnly = o.asset < SPOT_ASSET_OFFSET && (seed >> 25) % 4 == 0;
        uint256 tifPick = (seed >> 27) % 4;
        o.tif = tifPick == 0
            ? HLConstants.LIMIT_ORDER_TIF_GTC
            : tifPick == 1 ? HLConstants.LIMIT_ORDER_TIF_ALO : HLConstants.LIMIT_ORDER_TIF_IOC;
        uint32 refPerp = o.asset < SPOT_ASSET_OFFSET ? o.asset : spotOraclePerp[o.asset];
        if (refPerp == 0 || refPerp > 1000) o.px = 25e8;
        else if (pxSeed % 7 == 0) o.px = _limitNear(refPerp, !o.isBuy, 50); // passive side: does not cross
        else o.px = _limitNear(refPerp, o.isBuy, bound(pxSeed, 0, 160));
        o.sz = uint64(bound(szSeed, 1, 400)) * 1e6;
        uint256 cl = (seed >> 30) % 8;
        if (o.tif != HLConstants.LIMIT_ORDER_TIF_IOC || cl == 0) o.cloid = nextCloid++;
        if (cl == 1 && cloids.length > 0) o.cloid = cloids[(seed >> 33) % cloids.length];
        if (cl == 2) o.cloid = 0;
        _send(sender, o);
    }

    /// @dev Sends a placeOrder and checks it: outsiders never trade; an accepted opening perp order fits the exposure cap
    ///      as the contract counts it (and is compared with what is really on its way); an accepted resting opening
    ///      order is counted under its client id.
    struct Ord {
        uint32 asset;
        bool isBuy;
        uint64 px;
        uint64 sz;
        bool reduceOnly;
        uint8 tif;
        uint128 cloid;
    }

    uint256 internal expView;
    uint256 internal expTrue;
    uint256 internal expCap;

    function _send(address sender, Ord memory o) internal {
        bool perp = o.asset < SPOT_ASSET_OFFSET;
        bool opening = perp ? !o.reduceOnly : o.isBuy;
        uint256 notional = uint256(o.sz) * o.px / 1e10;
        (expView, expTrue, expCap) = _exposure(notional);
        bool reused = o.cloid != 0 && _cloidUsed(o.cloid);
        (, AssetState memory st) = vault.activeMarkets(o.asset);
        bool wasActive = st.active;
        (bool ok, bytes memory ret) = _call(K_ORDER, sender, _orderData(o));
        if (!ok) {
            // The fee refuses only an order that may open, never one that closes (a reduce-only perp order, a spot
            // sell): closing is never blocked for want of the leader's shares.
            if (ret.length >= 4 && bytes4(ret) == IOpenVault.LeaderStakeTooLow.selector) {
                if (!opening) _fail("a closing order was refused for the leader's stake");
                else openingRefusedForStake++;
            }
            return;
        }
        if (sender != leader && sender != trader) _fail("an outsider placed an order");
        if (reused) _fail("a client id was accepted twice");
        _checkTradeFee(o, opening, wasActive);
        if (o.cloid != 0) cloids.push(o.cloid);
        if (perp && opening && expCap != type(uint256).max) _exposureChecked(expView, expTrue, expCap);
        if (opening && o.tif != HLConstants.LIMIT_ORDER_TIF_IOC) {
            cg[o.cloid] = CloidGhost(o.asset, perp ? notional : 0, true);
            counted.push(o.cloid);
        }
    }

    /// @dev The platform's trading fee on one accepted order is paid by the leader alone, in their shares: at most the
    ///      leader's share (their shares / supply, before the call) of the rate on the order cap, what a sized order
    ///      at the cap pays, whatever the order's size or flags (audit H-1); nothing on a resting order; the leader's
    ///      shares down by exactly what the events say moved to the FeeRouter and the leader referrer, worth the fee
    ///      at the withdrawal price (so at least the fee at the mark price); and nothing else moved: the supply and
    ///      the NAV are the same to the unit, so the price for everyone else is too (review 5: nothing is sent on
    ///      HyperCore, nothing is burnt). An opening order on a market that was not active (`wasActive`) may activate
    ///      it, and a balance it held off the lists then joins the NAV: the NAV check stands aside for that one.
    function _checkTradeFee(Ord memory o, bool opening, bool wasActive) internal {
        if (o.tif != HLConstants.LIMIT_ORDER_TIF_IOC && (c.fees != 0 || c.feeShares != 0)) {
            _fail("a resting order paid a trading fee");
        }
        if (vault.totalSupply() != c.supplyBefore) _fail("an order changed the share supply");
        if (c.feeShares != 0 && (wasActive || !opening)) {
            if (_nav() != c.navBefore) _fail("a trading fee moved the NAV");
            if (_price() != c.priceBefore) _fail("a trading fee moved the share price");
        }
        if (c.navBefore > 0 && c.supplyBefore > 0) {
            uint256 feeBound = Math.mulDiv(
                uint256(c.navBefore) * vault.maxOrderNotionalBps() / BPS * factory.tunables().platformTradeFeeBps / BPS,
                c.leaderBefore,
                c.supplyBefore
            );
            if (c.fees > feeBound + 2) {
                _fail(
                    string.concat(
                        "trading fee over the leader's share of the order-cap bound: ",
                        vm.toString(c.fees),
                        " > ",
                        vm.toString(feeBound)
                    )
                );
            }
            if (c.fees > maxFeeSeen) maxFeeSeen = c.fees;
        }
        if (vault.balanceOf(leader) + c.feeShares != c.leaderBefore) {
            _fail("the leader's shares moved by other than the fee's shares");
        }
        if (c.fees != 0 && c.feeShares == 0) _fail("a trading fee was charged with no shares moved");
        // The shares moved are worth the fee at the withdrawal price, rounded up, so at least the fee at the mark
        // price before the call: never less.
        if (c.feeShares != 0 && Math.mulDiv(c.feeShares, c.priceBefore, PRICE_SCALE) + 1 < c.fees) {
            _fail("the fee's shares are worth less than the fee");
        }
        if (
            !opening && o.tif == HLConstants.LIMIT_ORDER_TIF_IOC && c.fees == 0
                && factory.tunables().platformTradeFeeBps != 0 && c.leaderBefore != 0
        ) closingFreeForStake++;
        leaderSharesPaid += c.feeShares;
    }

    function _orderData(Ord memory o) internal view returns (bytes memory) {
        return abi.encodeCall(vault.placeOrder, (o.asset, o.isBuy, o.px, o.sz, o.reduceOnly, o.tif, o.cloid));
    }

    function _exposureChecked(uint256 viewExposure, uint256 trueExposure, uint256 cap) internal {
        if (viewExposure > cap) _fail("opening order accepted past the exposure cap (contract's own count)");
        if (trueExposure > cap) {
            trueExposureOver++;
            uint256 overBps = (trueExposure - cap) * BPS / Math.max(cap, 1);
            if (overBps > trueExposureOverMaxBps) trueExposureOverMaxBps = overBps;
        }
    }

    function _cloidUsed(uint128 cloid) internal view returns (bool) {
        (uint64 placed,) = vault.cloidPlaced(cloid);
        return placed != 0;
    }

    /// @dev The exposure an opening perp order of `notional` would make: as the contract counts it (positions as of the
    ///      block, opening IOCs of the last `coreCreditBlocks` the positions have not grown by, resting opening orders
    ///      not released), and what is really there (positions, every opening perp order still on its way, resting
    ///      ones not released), and the cap. type(uint256).max cap: no cap or no NAV.
    function _exposure(uint256 notional) internal returns (uint256 viewExposure, uint256 trueExposure, uint256 cap) {
        int256 nav = _nav();
        if (nav <= 0 || vault.maxExposureBps() >= factory.NO_EXPOSURE_CAP_BPS()) return (0, 0, type(uint256).max);
        cap = uint256(nav) * vault.maxExposureBps() / BPS;
        uint256 positions = uint256(core.hlSummary(0, address(vault)).ntlPos);
        uint256 window = factory.tunables().coreCreditBlocks;
        uint256 recent = block.number > vault.recentOpenBlock() + window ? 0 : vault.recentOpen();
        uint256 base = recent == 0 ? positions : vault.recentOpenBase();
        uint256 landed = positions > base ? positions - base : 0;
        viewExposure = positions + (recent > landed ? recent - landed : 0) + vault.restingOpen() + notional;
        trueExposure = positions + writer.openInFlight(address(vault)) + vault.restingOpen() + notional;
    }

    /*//////////////////////////////////////////////////////////////
                         Liveness: everyone gets paid
    //////////////////////////////////////////////////////////////*/

    /// @notice HyperCore heals and markets calm (marks back on their oracles). Anyone drives every withdrawal to
    ///         payment (processWithdrawal / reactivate, time passing); then the leader stops the vault and
    ///         anyone closes everything and distributes until every holder is paid. Every call is checked as during the
    ///         campaign.

    function settleAll() external {
        // Every 16th queue / stop / distribution call is gas-estimated here (the campaign itself estimates every
        // one): an estimate runs the call twice more, and with 30 active assets a 30-call deep-profile sequence's
        // drive passed the test gas limit (~1.07B) at every 4th. Blocks are jumped, not stepped (`_advance`).
        gasEvery = 16;
        settling = true;
        settleHeal();
        // Until nothing is owed, bounded (review 3: 30 rounds were too few for a long queue of chunked rounds; a
        // deep-run counterexample needed 31, StrictRandomRegressions.test_fixed_deepRunCounterexample_*). PAY_ROUNDS
        // are hundreds of blocks and closing rounds.
        uint256 payRounds;
        for (; payRounds < PAY_ROUNDS && vault.lockedShares() != 0 && !vault.emergency(); payRounds++) {
            settlePayRound(payRounds);
        }
        if (payRounds > payRoundsMax) payRoundsMax = payRounds;
        settleStop();
        core.dropAllPending(address(vault));
        for (uint256 round = 0; round < DIST_ROUNDS && !distributionDone; round++) {
            settleDistRound(round);
        }
        settleChecks();
        settling = false;
    }

    /// @notice HyperCore heals (no late, refused or ignored actions) and marks go back onto their oracles.
    function settleHeal() public {
        writer.setChaos(0, 0, false);
        for (uint256 i = 0; i < perps.length; i++) {
            nextOracle[perps[i]] = oracle.px(perps[i]);
            nextMark[perps[i]] = oracle.px(perps[i]);
        }
        pendingPrices = true;
        // Past the longest lateness `chaos` gives an order (40 s, beyond `coreCreditBlocks`, which the contracts assume
        // bounds it, W5), so no order sent before the heal lands inside a round the drive sends and is read as its.
        _advance(Math.max(factory.tunables().coreCreditBlocks + 2, MAX_CHAOS_DELAY + 2));
        // An honest leader resends the cancels HyperCore ignored while it misbehaved (W6: a failed action is silent):
        // a resting spot buy left by an ignored cancel locks spot USDC (`hold`) that no funds request can take, and
        // before a stop only the leader can cancel it (review 3: a deep run's drive was "stuck" 834 USDC short with
        // 1,009 USDC on hold; anyone's way out is the overdue stop after WITHDRAWAL_GRACE, then `emergencyCancel`).
        core.dropAllPending(address(vault));
        _end();
    }

    /// @notice Every withdrawal is paid by now (or the vault was stopped), with one case the model allows: what is
    ///         left on HyperCore is under the exchange minimum on every market (no order can close it; a leaver's
    ///         slice of it stays with the holders who remain, charged as if closed), and the last leavers' quotes
    ///         exceed the USDC by what those remnants lock. Then the overdue stop is the way out: after
    ///         WITHDRAWAL_GRACE anyone stops the vault on the unpaid withdrawal, and the distribution follows.
    ///         Anything else unpaid is stuck. Then the leader stops the vault.
    function settleStop() public {
        if (vault.lockedShares() != 0 && !vault.emergency()) {
            uint256 cash = _cash();
            uint256 shortfall = vault.queueNeed() > cash ? vault.queueNeed() - cash : 0;
            if (_closable() || shortfall > _coreAccountValue()) {
                _record("liveness: a withdrawal is stuck", string.concat("owed ", vm.toString(vault.queueNeed())));
            } else {
                remnantStops++;
                uint256 id = vault.payHead();
                vm.warp(Math.max(block.timestamp, vault.withdrawal(id).requestedAt + vault.WITHDRAWAL_GRACE()));
                _advance(1);
                _call(
                    K_STOP,
                    outsiders[0],
                    abi.encodeCall(vault.triggerEmergency, (id, perps, new uint32[](0), new uint64[](0)))
                );
                if (!vault.emergency()) _record("liveness: no overdue stop", vm.toString(id));
                stops++;
            }
        }
        if (!vault.emergency()) {
            _call(K_STOP, leader, abi.encodeCall(vault.triggerEmergency, (0, perps, new uint32[](0), new uint64[](0))));
            stops++;
        }
    }

    /// @dev Whether an order can still close something: a perp position worth the exchange minimum (10 USD) or more,
    ///      a tracked token whose whole lots are, or equity in a HyperCore vault.
    function _closable() internal returns (bool) {
        for (uint256 i = 0; i < perps.length; i++) {
            PrecompileLib.Position memory p = core.readPosition(address(vault), perps[i]);
            if (p.szi == 0) continue;
            uint256 size = uint256(uint64(p.szi < 0 ? -p.szi : p.szi));
            uint256 notional = size * oracle.px(perps[i]) / 10 ** (PrecompileLib.perpAssetInfo(perps[i]).szDecimals + 2);
            if (notional >= vault.DUST_USD()) return true;
        }
        for (uint256 i = 0; i < spotAssets.length; i++) {
            uint256 bal = core.readSpotBalance(address(vault), spotToken[spotAssets[i]]).total;
            if ((bal / 1e6 * 1e6) * oracle.px(spotOraclePerp[spotAssets[i]]) / 1e6 >= vault.DUST_USD()) return true;
        }
        (,,, address[] memory coreVaults) = vault.lists();
        return coreVaults.length != 0;
    }

    /// @dev The HyperCore perp account's value (USDC, 6 decimals), plus its free spot USDC.
    function _coreAccountValue() internal returns (uint256) {
        int64 v = PrecompileLib.accountMarginSummary(0, address(vault)).accountValue;
        PrecompileLib.SpotBalance memory sb = core.readSpotBalance(address(vault), 0);
        return (v > 0 ? uint256(uint64(v)) : 0) + uint256(sb.total) / 100;
    }

    /// @notice One round of paying withdrawals as anyone can: reactivate what is hidden, processWithdrawal on up to 10
    ///         unpaid withdrawals (each call pays what it can, sends the closing round when one is due and asks for
    ///         the USDC); the credit window every fourth round (the next closing round waits for it), a few blocks
    ///         otherwise.
    function settlePayRound(uint256 round) public {
        {
            _advance(1);
            _reactivateHidden();
            uint256 next = vault.nextWithdrawalId();
            uint256 tries;
            for (uint256 id = vault.payHead(); id < next && tries < 10; id++) {
                if (_paid(vault, id)) continue;
                tries++;
                (bool ok,) =
                    _call(K_PROCESS, outsiders[0], abi.encodeCall(vault.processWithdrawal, (id, new uint32[](0))));
                if (ok) _checkProcessed();
            }
            _advance(round % 4 == 3 ? factory.tunables().coreCreditBlocks + 2 : 3);
            _end();
        }
    }

    /// @dev A `distribute` that reverted `PositionsOpen` while nothing an order can close is left (every perp flat,
    ///      every tracked token's whole lots worth less than the 10 USD order minimum at its oracle, no HyperCore vault
    ///      equity): the distribution must never wait on a balance no sale can take
    ///      (StrictRandomRegressions.test_fixed_subLotTokenDustDoesNotBlockTheDistribution). Counts balances worth 10
    ///      USD or more whose sellable part is less, which the old dust test waited on.
    function _checkDustBlock(bool ok, bytes memory ret) internal {
        TrackedSpot[] memory tracked = _tracked();
        bool subLot;
        for (uint256 i = 0; i < spotAssets.length; i++) {
            uint32 asset = spotAssets[i];
            if (!_isTracked(tracked, spotToken[asset])) continue;
            uint256 bal = core.readSpotBalance(address(vault), spotToken[asset]).total;
            uint256 px = oracle.px(spotOraclePerp[asset]);
            // Lots of 0.01 token (1e6 wei); value = wei x raw oracle / 1e6 (USDC, 6 decimals).
            if ((bal / 1e6 * 1e6) * px / 1e6 >= vault.DUST_USD()) return;
            if (bal * px / 1e6 >= vault.DUST_USD()) subLot = true;
        }
        if (subLot) subLotDustSeen++;
        if (ok || ret.length < 4 || bytes4(ret) != IOpenVault.PositionsOpen.selector) return;
        for (uint256 i = 0; i < perps.length; i++) {
            if (core.readPosition(address(vault), perps[i]).szi != 0) return;
        }
        (,,, address[] memory coreVaults) = vault.lists();
        if (coreVaults.length != 0) return;
        _record("token stuck under the minimum", "distribute waits on a balance no order can sell");
    }

    function _reactivateHidden() internal {
        for (uint256 i = 0; i < perps.length; i++) {
            if (core.readPosition(address(vault), perps[i]).szi == 0) continue;
            (, AssetState memory s) = vault.activeMarkets(perps[i]);
            if (!s.active) _call(K_REACTIVATE, outsiders[0], abi.encodeCall(vault.reactivate, (perps[i])));
        }
        TrackedSpot[] memory tracked = _tracked();
        for (uint256 i = 0; i < spotAssets.length; i++) {
            if (_isTracked(tracked, spotToken[spotAssets[i]]) || _tokenValue(spotAssets[i]) < vault.DUST_USD()) {
                continue;
            }
            _call(K_REACTIVATE, outsiders[0], abi.encodeCall(vault.reactivate, (spotAssets[i])));
        }
    }

    /// @notice One round of the distribution as anyone can run it: emergencyClose until nothing is due, blocks for the
    ///         fills, distribute. (A stop cancels resting orders by HyperCore order id, `emergencyCancel`; the simulator
    ///         cannot match order ids, so `settleAll` drops them directly before the first round.)
    function settleDistRound(uint256 round) public {
        {
            _queueWarp(vault.EMERGENCY_STEP_DELAY());
            _advance(1);
            _reactivateHidden();
            for (uint256 k = 0; k < 6; k++) {
                (bool ok,) = _call(K_ECLOSE, outsiders[1], abi.encodeCall(vault.emergencyClose, (perps)));
                if (!ok) break;
            }
            _advance(round % 4 == 3 ? factory.tunables().coreCreditBlocks + 1 : 3);
            for (uint256 k = 0; k < 3 && !distributionDone; k++) {
                (bool done, bytes memory ret) =
                    _call(K_DISTRIBUTE, outsiders[1], abi.encodeCall(vault.distribute, (10)));
                _checkDustBlock(done, ret);
                if (done) {
                    uint256 paid = abi.decode(ret, (uint256));
                    // Done once a call pays nobody with every round through and nothing left to share (below dust
                    // idle on HyperEVM and free on HyperCore; a call that asked HyperCore for USDC pays it a block
                    // later). The queue's shares are paid as their holders' (they are in the balances); the records
                    // stay as they were at the stop. And no USDC asked from HyperCore still on its way (neither free
                    // there nor idle here yet): the last request two blocks old.
                    distributionDone = paid == 0 && vault.paidPerShare() != 0
                        && vault.distributeCursor() >= vault.holderCount() && vault.idleAssets() < vault.DUST_USD()
                        && _coreFree() < vault.DUST_USD() && vault.lastFundsRequestBlock() + 2 <= block.number;
                }
                _advance(2);
            }
            _end();
        }
    }

    /// @notice After the distribution: every holder paid every round, nothing owed, nothing left on HyperEVM.
    function settleChecks() public {
        settled = true;
        if (!distributionDone) {
            _record("liveness: distribution stuck", "");
            return;
        }
        uint256 pps = vault.paidPerShare();
        for (uint256 i = 0; i < depositors.length + 2; i++) {
            address h = i < depositors.length ? depositors[i] : i == depositors.length ? leader : feeRouter;
            if (vault.balanceOf(h) != 0 && vault.holderPaidPerShare(h) != pps) {
                _record("liveness: holder unpaid", vm.toString(h));
            }
        }
        if (vault.idleAssets() >= vault.DUST_USD()) _record("liveness: USDC undistributed", "");
    }
}
