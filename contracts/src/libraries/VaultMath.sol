// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

import {
    BPS,
    DRAWDOWN_PEAK_CAP_BPS,
    EMERGENCY_BAND_PER_HOUR_BPS,
    EMERGENCY_BAND_START_BPS,
    EMERGENCY_PRICE_BAND_BPS,
    FIXED_AMOUNT,
    FRACTION_ONE,
    MIN_ORDER_USD,
    PPM,
    PRICE_SCALE
} from "../types/Constants.sol";

/// @title VaultMath
/// @notice Every formula of the vault's accounting, in one place: the one asset function and its three sides, the
///         deposit and withdrawal quotes, the fees, the closing charge and the closing rounds' fraction, the
///         distribution after a stop, the drawdown test and the emergency band. Pure: the modules read HyperCore and
///         their storage, pass the numbers in and write or send what comes out; they keep no arithmetic of their own.
///         `test/vectors/VaultMathVectors.t.sol` writes golden vectors of every function (`vectors/vault-math.json`)
///         that the site's mirror (`web/lib/vaults/math.ts`) is checked against.
/// @dev External library, linked at deploy like CoreValuation and CoreOrders; the small helpers the walks call per
///      market are internal (inlined). Units: USDC and USD amounts 6 decimals; shares 18 decimals; prices USDC per
///      share with 18 decimals (PRICE_SCALE); `*Bps` basis points, `*Ppm` millionths.
library VaultMath {
    /// @notice What the one asset function reads, as of the block's start (see ARCHITECTURE.md, "One model").
    /// @param evm E: USDC the contract holds on HyperEVM. @param reserved R: unclaimed payouts and USDC set aside by
    ///        the distribution (not the holders'). @param owed O: unpaid withdrawal records (fixed claims).
    /// @param transit T: USDC sent to HyperCore that HyperCore does not show yet. @param core C: the HyperCore account
    ///        at the mark. @param unsellable U: tracked token value no order can sell.
    /// @param gapUp G⁺: what held perps are worth more at the side of mark and oracle worse for an entrant.
    /// @param gapDown G⁻: what they are worth less at the side worse for a leaver. @param supply S: the share supply.
    struct Assets {
        uint256 evm;
        uint256 reserved;
        uint256 owed;
        uint256 transit;
        int256 core;
        uint256 unsellable;
        uint256 gapUp;
        uint256 gapDown;
        uint256 supply;
    }

    /*//////////////////////////////////////////////////////////////
                        One asset function, one price
    //////////////////////////////////////////////////////////////*/

    /// @notice A = E − R − O + T + C: what the shares are worth at the mark (signed; the share price, the drawdown,
    ///         order sizing and the liquidity buffer read it).
    function assets(Assets memory a) public pure returns (int256) {
        return int256(a.evm) - int256(a.reserved) - int256(a.owed) + int256(a.transit) + a.core;
    }

    /// @notice A − G⁻ − U: what a leaver's shares are worth (the side worse for them, without what no sale can take);
    ///         0 when nothing is left at that side, when neither side trades (`VaultInsolvent`).
    function exitValue(Assets memory a) public pure returns (uint256) {
        int256 v = assets(a) - int256(a.gapDown) - int256(a.unsellable);
        return v > 0 ? uint256(v) : 0;
    }

    /// @notice A + G⁺: what an entrant pays for; 0 when `exitValue` is 0.
    function entryValue(Assets memory a) external pure returns (uint256) {
        return exitValue(a) == 0 ? 0 : uint256(assets(a) + int256(a.gapUp));
    }

    /// @notice USDC per share (18 decimals) of `value` over `supply`.
    function price(uint256 value, uint256 supply) internal pure returns (uint256) {
        return Math.mulDiv(value, PRICE_SCALE, supply);
    }

    /// @notice Shares (18 decimals) that `value` buys at `price_`.
    function sharesAt(uint256 value, uint256 price_) internal pure returns (uint256) {
        return Math.mulDiv(value, PRICE_SCALE, price_);
    }

    /// @notice What `shares` are worth at `price_` (USDC, 6 decimals).
    function valueOf(uint256 shares, uint256 price_) internal pure returns (uint256) {
        return Math.mulDiv(shares, price_, PRICE_SCALE);
    }

    /*//////////////////////////////////////////////////////////////
                                 Deposits
    //////////////////////////////////////////////////////////////*/

    /// @notice A deposit of `x` USDC into a vault worth `entryAssets` (A + G⁺) with `supply` shares: the platform's
    ///         fee (`platformPpm` of `x`, 0 under a referee discount), the leader's entry fee (`entryBps` of the rest,
    ///         kept in the vault for those already in, so the shares are priced as if it were there) and the shares
    ///         minted, `(net − entryFee) · S / (entryAssets + entryFee)`; `price_` is the entry price shown.
    function mint(uint256 x, uint32 platformPpm, uint16 entryBps, uint256 entryAssets, uint256 supply)
        external
        pure
        returns (uint256 platformFee, uint256 entryFee, uint256 shares, uint256 price_)
    {
        price_ = price(entryAssets, supply);
        platformFee = x * platformPpm / PPM;
        uint256 net = x - platformFee;
        entryFee = net * entryBps / BPS;
        shares = Math.mulDiv(net - entryFee, supply, entryAssets + entryFee);
    }

    /// @notice A holder's average entry price after buying `shares` at `paid` per share, holding `held` bought at
    ///         `entry` on average.
    function blendedEntry(uint256 held, uint256 entry, uint256 shares, uint256 paid) external pure returns (uint256) {
        return Math.mulDiv(held, entry, held + shares) + Math.mulDiv(shares, paid, held + shares);
    }

    /*//////////////////////////////////////////////////////////////
                                Withdrawals
    //////////////////////////////////////////////////////////////*/

    /// @notice Shares of a withdrawal of `shares` at exit price `pOut` that go to the leader and the platform:
    ///         `feeBps` of the holder's gain above their `entry` price; none for the leader and the platform
    ///         (`exempt`), none without a gain.
    function perfFeeShares(uint256 shares, uint256 entry, uint256 pOut, uint16 feeBps, bool exempt)
        external
        pure
        returns (uint256)
    {
        if (exempt || feeBps == 0 || pOut <= entry) return 0;
        return Math.mulDiv(shares, (pOut - entry) * feeBps, pOut * BPS);
    }

    /// @notice The split of a performance or trading fee `fee` (shares or USDC): the platform's part (`platformBps` of
    ///         it), of which the payer's referrer gets `shareBps` (nothing without a referrer) and the platform the
    ///         rest; the leader gets what is left. A deposit's platform fee is split the same with `platformBps` = BPS.
    function referralSplit(uint256 fee, uint16 platformBps, uint16 shareBps, bool hasReferrer)
        external
        pure
        returns (uint256 toReferrer, uint256 toPlatform, uint256 toLeader)
    {
        uint256 platform = fee * platformBps / BPS;
        toReferrer = hasReferrer ? platform * shareBps / BPS : 0;
        toPlatform = platform - toReferrer;
        toLeader = fee - platform;
    }

    /// @notice A withdrawal burning `burned` shares at exit price `pOut` whose share of the positions and balances is
    ///         the slices `notionals` (USDC, 6 decimals; one per market, CoreValuation.closeSlices), each market with
    ///         its closing band `bands` (bps): `gross`, what the shares are worth; `notional`, the slices together;
    ///         `charge`, the fixed closing charge, the sum over the slices of (the market's closing band + the
    ///         platform's taker fee + the vault's close fee) × the slice, at most `gross`, kept by the vault; `paid`,
    ///         what the withdrawal is owed. Swing pricing: the charge is what closing the share is expected to cost
    ///         the holders who stay, paid whether or not any order goes out for it.
    function exit(
        uint256 burned,
        uint256 pOut,
        uint256[] memory notionals,
        uint256[] memory bands,
        uint16 takerBps,
        uint16 closeBps
    ) internal pure returns (uint256 gross, uint256 notional, uint256 charge, uint256 paid) {
        gross = valueOf(burned, pOut);
        for (uint256 i = 0; i < notionals.length; i++) {
            notional += notionals[i];
            charge += notionals[i] * (bands[i] + takerBps + closeBps) / BPS;
        }
        charge = Math.min(charge, gross);
        paid = gross - charge;
    }

    /// @notice What a withdrawal owed `owed` (fixed at its request: `shares` at the exit price then, less `charge`) is
    ///         paid at share price `price_` now: the lesser of that and the same shares at `price_` less the same
    ///         charge (nothing when the charge is more than they are worth). The leaver bears a fall of the price
    ///         between the request and the payment as a holder would and gets no more than the fixed amount when it
    ///         rises; the difference stays with the holders (review 14, R14-4). `price_` FIXED_AMOUNT: the fixed
    ///         amount (after a stop, when nothing is priced).
    function payout(uint256 owed, uint256 shares, uint256 charge, uint256 price_) internal pure returns (uint256) {
        if (price_ == FIXED_AMOUNT) return owed;
        uint256 worth = valueOf(shares, price_);
        return Math.min(owed, worth > charge ? worth - charge : 0);
    }

    /// @notice The fraction (FRACTION_ONE = all) of every position and balance a closing round closes: what the queue
    ///         is short, `shortfall` (USDC owed beyond the free USDC on HyperEVM and HyperCore), over `locked`, what
    ///         closing everything would free (the HyperCore account's value less its free USDC), at most all of it.
    function roundFraction(uint256 shortfall, uint256 locked) internal pure returns (uint256) {
        return Math.min(Math.mulDiv(shortfall, FRACTION_ONE, locked), FRACTION_ONE);
    }

    /// @notice `num / den` of a position of `size`, and its notional (part × px / unit = USD with 6 decimals). A
    ///         slice below the exchange minimum is dropped, or with `grow` grown to it (at most the whole position).
    function slice(uint256 size, uint256 num, uint256 den, uint256 px, uint256 unit, bool grow)
        internal
        pure
        returns (uint256 part, uint256 notional)
    {
        part = Math.min(Math.mulDiv(size, num, den), size);
        notional = Math.mulDiv(part, px, unit);
        if (notional >= MIN_ORDER_USD) return (part, notional);
        if (!grow) return (0, 0);
        part = Math.min(Math.mulDiv(MIN_ORDER_USD, unit, px, Math.Rounding.Ceil), size);
        notional = Math.mulDiv(part, px, unit);
    }

    /*//////////////////////////////////////////////////////////////
                                  Trading
    //////////////////////////////////////////////////////////////*/

    /// @notice The platform's trading fee on a market order of `notional` (at most `cap`, the order cap): `rateBps` of
    ///         it times the leader's share of the vault (`leaderShares / supply`), as `fee` USDC; the leader's
    ///         `shares` worth it at the exit price (`exitAssets` over `supply`, rounded up against the leader; 0 while
    ///         the vault is worth nothing at that side); the leader's `free` shares above the vault's minimum share
    ///         (`minShareBps` of the supply, which the move leaves as it is); and that `price_`.
    function tradeFee(
        uint256 notional,
        uint256 cap,
        uint16 rateBps,
        uint256 leaderShares,
        uint256 supply,
        uint256 exitAssets,
        uint16 minShareBps
    ) external pure returns (uint256 fee, uint256 shares, uint256 free, uint256 price_) {
        fee = Math.mulDiv(Math.min(notional, cap) * rateBps, leaderShares, BPS * supply);
        if (exitAssets != 0) {
            shares = Math.mulDiv(fee, supply, exitAssets, Math.Rounding.Ceil);
            price_ = price(exitAssets, supply);
        }
        uint256 floor = Math.ceilDiv(supply * minShareBps, BPS);
        free = minShareBps == 0 ? leaderShares : (leaderShares > floor ? leaderShares - floor : 0);
    }

    /// @notice The order cap: `maxNotionalBps` of the vault's assets `nav` (0 when it is worth nothing).
    function orderCap(int256 nav, uint256 maxNotionalBps) internal pure returns (uint256) {
        return nav > 0 ? uint256(nav) * maxNotionalBps / BPS : 0;
    }

    /// @notice Perp exposure an opening order of `notional` would bring the vault to: the `positions` now, the opening
    ///         IOCs of the credit window (`recentOpen`) the positions have not grown by yet (from `recentOpenBase`),
    ///         every resting opening order (`restingOpen`) and the order itself.
    function exposure(
        uint256 positions,
        uint256 recentOpen,
        uint256 recentOpenBase,
        uint256 restingOpen,
        uint256 notional
    ) internal pure returns (uint256) {
        uint256 landed = positions > recentOpenBase ? positions - recentOpenBase : 0;
        return positions + (recentOpen > landed ? recentOpen - landed : 0) + restingOpen + notional;
    }

    /// @notice What a deposit sends to HyperCore of `idle` USDC: all but `bufferBps` of the vault's assets `nav`.
    function deployable(uint256 idle, int256 nav, uint16 bufferBps) internal pure returns (uint256) {
        uint256 keep = nav > 0 ? uint256(nav) * bufferBps / BPS : 0;
        return idle > keep ? idle - keep : 0;
    }

    /*//////////////////////////////////////////////////////////////
                          Distribution after a stop
    //////////////////////////////////////////////////////////////*/

    /// @notice A distribution round of `idle` USDC over `supply` shares: what it adds to `paidPerShare` (18 decimals)
    ///         and the USDC it sets aside for the holders (what that adds up to, so nothing is paid twice).
    function distributionRound(uint256 idle, uint256 supply)
        external
        pure
        returns (uint256 addPerShare, uint256 setAside)
    {
        addPerShare = price(idle, supply);
        setAside = valueOf(supply, addPerShare);
    }

    /// @notice A holder's payout for the rounds since `lastPaid` up to `paidPerShare`, on `shares`: `gross`, and the
    ///         performance fee on it, `feeBps` of what the payout per share has gone past their `entry` price in
    ///         these rounds (none for the leader and the platform, `exempt`), computed once and never above `gross`.
    function distributionPayout(
        uint256 shares,
        uint256 paidPerShare,
        uint256 lastPaid,
        uint256 entry,
        uint16 feeBps,
        bool exempt
    ) external pure returns (uint256 gross, uint256 fee) {
        gross = valueOf(shares, paidPerShare - lastPaid);
        uint256 from = Math.max(lastPaid, entry);
        if (exempt || feeBps == 0 || paidPerShare <= from) return (gross, 0);
        fee = Math.min(Math.mulDiv(shares, (paidPerShare - from) * feeBps, PRICE_SCALE * BPS), gross);
    }

    /*//////////////////////////////////////////////////////////////
                             Drawdown, emergency
    //////////////////////////////////////////////////////////////*/

    /// @notice Whether price `p` is below the daily `checkpoint` by `limitBps`, or below the highest checkpoint
    ///         `peak` by twice the limit (a slow bleed under the daily limit is caught by the second), at most
    ///         DRAWDOWN_PEAK_CAP_BPS. Never, when the limit is 100% (the stop is off).
    function belowDrawdown(uint256 p, uint256 checkpoint, uint256 peak, uint16 limitBps) external pure returns (bool) {
        if (limitBps >= BPS) return false;
        return p * BPS < checkpoint * (BPS - limitBps)
            || p * BPS < peak * (BPS - Math.min(2 * uint256(limitBps), DRAWDOWN_PEAK_CAP_BPS));
    }

    /// @notice Price band of an emergency closing step `elapsed` seconds after the stop: narrow at first, wider by
    ///         EMERGENCY_BAND_PER_HOUR_BPS an hour up to EMERGENCY_PRICE_BAND_BPS.
    function emergencyBand(uint256 elapsed) internal pure returns (uint256) {
        return
            Math.min(
                EMERGENCY_BAND_START_BPS + elapsed * EMERGENCY_BAND_PER_HOUR_BPS / 1 hours, EMERGENCY_PRICE_BAND_BPS
            );
    }
}
