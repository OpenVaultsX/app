// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

import {CoreWriterLib} from "@hyper-evm-lib/src/CoreWriterLib.sol";
import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";

import {IOpenVault} from "../interfaces/IOpenVault.sol";
import {
    BPS,
    CLOSE_BUY_KEY,
    EMERGENCY_STEP_DELAY,
    HIP3_ASSET_OFFSET,
    LEADER_TOUCHED_KEY,
    MIN_ORDER_USD,
    SPOT_ASSET_OFFSET,
    SPOT_KEY,
    UNTRACKED_STEP_BPS
} from "../types/Constants.sol";
import {CloseArgs, CloseResult, RoundWalk, Slice, TrackedSpot, Withdrawal} from "../types/VaultTypes.sol";
import {CoreValuation} from "./CoreValuation.sol";
import {VaultMath} from "./VaultMath.sol";

/// @title CoreOrders
/// @notice Orders the vault sends to HyperCore by itself: closing a fraction of positions (for withdrawals and the
///         emergency stop), the sales of `sellUntrackedSpot`, and the price band checks of strict-mode orders.
///         CoreWriter prices and sizes are 1e8 × the human value.
/// @dev External library: runs via DELEGATECALL, so CoreWriter actions are sent from the vault's address.
library CoreOrders {
    /// @dev Perp prices have at most 6 - szDecimals decimals (Hyperliquid tick rules).
    uint8 internal constant PERP_MAX_DECIMALS = 6;
    /// @dev Spot prices have at most 8 - szDecimals decimals (Hyperliquid tick rules).
    uint8 internal constant SPOT_MAX_DECIMALS = 8;
    /// @dev Most markets one call of a closing round or of a stop step looks at, whether it sends them an order or not
    ///      (a held perp costs four precompile reads, a flat one or a token fewer): with OpenVaultBase.CLOSES_PER_CALL
    ///      orders the call fits a small block whatever the active set holds (test/audit/M9_MarketsFitASmallBlock).
    uint256 internal constant MARKETS_PER_CALL = 16;
    /// @dev Share of a HyperCore vault's equity an exit leaves in it (see `_exitVault`).
    uint256 internal constant VAULT_LEAVE_BPS = 10;
    /// @dev The least an exit leaves in a HyperCore vault (USDC, 6 decimals): a dollar over the $5 HyperCore wants
    ///      left, for the drift between the block and the transfer (see `_exitVault`).
    uint256 internal constant MIN_VAULT_LEAVE = 6e6;

    /// @notice Strict-mode order check: the limit within `bandBps` of `oracleAsset`'s oracle and, unless the order
    ///         only reduces (`notional` 0), the notional at most `maxNotionalBps` of the NAV. Returns the cap
    ///         (`maxNotionalBps` of the NAV), which the trading fee (OpenVaultOps.placeOrder) is charged on at most.
    function checkOrder(
        uint32 oracleAsset,
        uint64 limitPx,
        uint256 notional,
        uint256 bandBps,
        int256 nav,
        uint256 maxNotionalBps
    ) external view returns (uint256 maxNotional) {
        if (oracleAsset >= HIP3_ASSET_OFFSET) requireInHip3Band(oracleAsset, limitPx, bandBps);
        else requireInBand(oracleAsset, limitPx, bandBps);
        maxNotional = VaultMath.orderCap(nav, maxNotionalBps);
        if (notional > maxNotional) revert IOpenVault.OrderTooLarge(notional, maxNotional);
    }

    /// @notice HIP-3 perps: the dex deployer posts the oracle with no per-update limit (knowledge H1), so `limitPx` must
    ///         be within `bandBps` of the mark (which also follows the book, H2) and the mark within `bandBps` of the
    ///         oracle. Moving the price then takes both the deployer's oracle and the book.
    function requireInHip3Band(uint32 asset, uint64 limitPx, uint256 bandBps) public view {
        uint256 markPx = _markNearOracle(CoreValuation.perpIndex(asset), bandBps);
        if (limitPx * BPS < markPx * (BPS - bandBps) || limitPx * BPS > markPx * (BPS + bandBps)) {
            revert IOpenVault.PriceOutOfBand(limitPx, markPx);
        }
    }

    /// @dev Reverts unless perp `perp`'s mark is within `bandBps` of its oracle; returns the mark (1e8 × price).
    function _markNearOracle(uint32 perp, uint256 bandBps) private view returns (uint256 markPx) {
        uint256 scale = 10 ** (2 + PrecompileLib.perpAssetInfo(perp).szDecimals);
        markPx = uint256(PrecompileLib.markPx(perp)) * scale;
        uint256 oraclePx = uint256(PrecompileLib.oraclePx(perp)) * scale;
        if (markPx * BPS < oraclePx * (BPS - bandBps) || markPx * BPS > oraclePx * (BPS + bandBps)) {
            revert IOpenVault.MarkOffOracle(markPx, oraclePx);
        }
    }

    /// @notice Reverts unless `limitPx` is within `bandBps` of the perp's oracle price.
    function requireInBand(uint32 asset, uint64 limitPx, uint256 bandBps) public view {
        uint256 oraclePx = CoreValuation.oracleE8(asset);
        uint256 low = oraclePx * (BPS - bandBps) / BPS;
        uint256 high = oraclePx * (BPS + bandBps) / BPS;
        if (limitPx < low || limitPx > high) revert IOpenVault.PriceOutOfBand(limitPx, oraclePx);
    }

    /// @notice Closes `c.num / c.den` of the vault's position in perp `asset` with a reduce-only IOC order, at no worse
    ///         than `c.bandBps` past both the oracle and the mark price (the NAV values positions at the mark, so the
    ///         close costs at most `c.bandBps` of what it was counted at). Records the order in `sent` when
    ///         `c.record`. Returns the notional sent (6 decimals).
    /// @return notional The notional sent (6 decimals). @return held Whether the vault holds a position in `asset` (a
    ///         slice under the exchange minimum sends nothing and leaves it with the holders who remain, charged as
    ///         if closed).
    function closePerp(uint32 asset, CloseArgs memory c, Slice[] storage sent)
        external
        returns (uint256 notional, bool held)
    {
        Slice memory s;
        (notional, s) = _closePerp(asset, c);
        held = s.before != 0;
        if (notional != 0 && c.record) sent.push(s);
    }

    /// @notice `closePerp` without a record (the stop).
    function closePerp(uint32 asset, CloseArgs memory c) external returns (uint256 notional) {
        (notional,) = _closePerp(asset, c);
    }

    /// @notice One call of a withdrawal's closing round (Strict mode): closes `c.num / c.den` of each perp in `perps`,
    ///         then sells the same fraction of each spot token in `spots`, in list order, from where the round's last
    ///         call stopped (`walk`; a round's first call starts at the top). It stops after its `c.max`-th order or
    ///         once it has looked at MARKETS_PER_CALL markets and records where (`walk`, one storage write per call);
    ///         a market with nothing to send (flat, empty, or a slice under the exchange minimum) costs its reads and
    ///         no order. The caller keeps one round partly sent at a time and `prune` waits for it, so the lists only
    ///         grow meanwhile and each market is walked once. Every order sent is recorded in `sent` (what the
    ///         withdrawal's resolution compares with the positions once the orders have landed).
    function closeRound(
        uint32[] storage perps,
        TrackedSpot[] storage spots,
        RoundWalk storage walk,
        uint256 id,
        CloseArgs memory c,
        Slice[] storage sent
    ) external returns (CloseResult memory r) {
        RoundWalk memory w = walk;
        bool resumed = w.id != 0;
        if (w.id != id + 1) (w.id, w.perps, w.spots) = (uint128(id + 1), 0, 0);
        uint256 left = c.max;
        uint256 looks = MARKETS_PER_CALL;
        for (uint256 n = perps.length; w.perps < n; w.perps++) {
            if (left == 0 || looks == 0) return _pause(walk, w, r);
            looks--;
            (uint256 part, Slice memory s) = _closePerp(perps[w.perps], c);
            if (part != 0) {
                left--;
                sent.push(s);
            }
            r.notional += part;
        }
        for (uint256 n = spots.length; w.spots < n; w.spots++) {
            if (left == 0 || looks == 0) return _pause(walk, w, r);
            looks--;
            (uint256 part, Slice memory s) = _sellSpot(spots[w.spots], c, 0);
            if (part != 0) {
                left--;
                sent.push(s);
            }
            r.notional += part;
        }
        if (resumed) _record(walk, RoundWalk(0, 0, 0));
        r.done = true;
    }

    /// @dev Records where a closing round stopped, for its next call.
    function _pause(RoundWalk storage walk, RoundWalk memory w, CloseResult memory r)
        private
        returns (CloseResult memory)
    {
        _record(walk, w);
        return r;
    }

    /// @dev Writes `w` to `walk` (one slot).
    function _record(RoundWalk storage walk, RoundWalk memory w) private {
        (walk.id, walk.perps, walk.spots) = (w.id, w.perps, w.spots);
    }

    /// @notice One step of the stop (Strict mode): closes all of each perp in `perps` and sells all of each spot token
    ///         in `spots` not closed within `delay` (by `closedAt`, perps by asset id, spot tokens by 10000 + spot
    ///         index), with reduce-only IOCs within `c.bandBps`. It stops after its `c.max`-th order or once it has
    ///         looked at MARKETS_PER_CALL due markets (a market with nothing to send costs its reads and no order); the
    ///         next call goes on with the markets still due.
    /// @return notional Notional sent (6 decimals).
    /// @return stepped Some market was due.
    function closeDue(
        uint32[] storage perps,
        TrackedSpot[] storage spots,
        mapping(uint32 => uint64) storage closedAt,
        uint256 delay,
        CloseArgs memory c
    ) external returns (uint256 notional, bool stepped) {
        uint256 left = c.max;
        uint256 looks = MARKETS_PER_CALL;
        uint256 n = perps.length;
        for (uint256 i = 0; i < n; i++) {
            uint32 asset = perps[i];
            if (!_due(closedAt, asset, delay)) continue;
            if (left == 0 || looks == 0) return (notional, stepped);
            looks--;
            (uint256 part,) = _closePerp(asset, c);
            if (part != 0) left--;
            closedAt[asset] = uint64(block.timestamp);
            stepped = true;
            notional += part;
        }
        n = spots.length;
        for (uint256 i = 0; i < n; i++) {
            TrackedSpot memory spot = spots[i];
            uint32 asset = uint32(SPOT_ASSET_OFFSET + spot.spotIndex);
            if (!_due(closedAt, asset, delay)) continue;
            if (left == 0 || looks == 0) return (notional, stepped);
            looks--;
            (uint256 part,) = _sellSpot(spot, c, 0);
            if (part != 0) left--;
            closedAt[asset] = uint64(block.timestamp);
            stepped = true;
            notional += part;
        }
    }

    /// @dev Whether `asset` was not closed within `delay`.
    function _due(mapping(uint32 => uint64) storage closedAt, uint32 asset, uint256 delay) private view returns (bool) {
        uint64 last = closedAt[asset];
        return last == 0 || block.timestamp >= last + delay;
    }

    /// @notice What filled of the orders in `sent` (USDC, 6 decimals), read now that they have landed, and `total`,
    ///         what they sent (review 12). A slice's notional is part × ref / unit. Three readings:
    ///         - a strict vault's slice the leader left alone (no `placeOrder` on its market while the round was out
    ///           and unread): the position's or balance's fall since the send, up to `part` (only the close moved it,
    ///           bar a liquidation); no band check, so an honest fill followed by a move is paid;
    ///         - a slice the leader touched (LEADER_TOUCHED_KEY): the fall cannot be told from the leader's own
    ///           order, so the band decides alone: `part` when the market's reference now (the worse side for the
    ///           close, as it was banded) is within the leaver's `bandBps` of `ref`, else nothing;
    ///         - an Agent-mode slice (`agent`): the key trades on HyperCore directly and nothing is recorded; the fall
    ///           up to `part` when the reference now is within the band, else nothing.
    function filled(Slice[] storage sent, TrackedSpot[] storage spots, uint16 bandBps, bool agent)
        external
        view
        returns (uint256 filledNotional, uint256 total)
    {
        uint256 n = sent.length;
        for (uint256 i = 0; i < n; i++) {
            Slice memory s = sent[i];
            uint8 decimals = uint8(s.key >> 32);
            bool spot = s.key & SPOT_KEY != 0;
            uint64 now_;
            uint256 refNow;
            if (spot) {
                now_ = PrecompileLib.spotBalance(address(this), uint32(s.key)).total;
                refNow = _spotRefNow(spots, uint32(s.key));
            } else {
                uint32 perp = CoreValuation.perpIndex(uint32(s.key));
                now_ = _size(PrecompileLib.position(address(this), perp).szi);
                refNow = _perpRefNow(perp, decimals, s.key & CLOSE_BUY_KEY != 0);
            }
            uint256 notional = Math.mulDiv(s.part, s.ref, spot ? 10 ** (uint256(decimals) + 2) : 10 ** decimals * 100);
            total += notional;
            bool touched = s.key & LEADER_TOUCHED_KEY != 0;
            if (touched || agent) {
                bool buy = s.key & CLOSE_BUY_KEY != 0;
                bool inBand = buy
                    ? refNow * BPS <= uint256(s.ref) * (BPS + bandBps)
                    : refNow * BPS >= uint256(s.ref) * (BPS - bandBps);
                if (!inBand) continue;
                if (touched) {
                    filledNotional += notional;
                    continue;
                }
            }
            filledNotional += VaultMath.filledOf(s.before, s.part, now_, uint64(notional));
        }
    }

    /// @dev `perp`'s reference now, as `_closePerp` bands a close of it (1e8 × price): the lower of mark and oracle
    ///      for a buy, the higher for a sell.
    function _perpRefNow(uint32 perp, uint8 szDecimals, bool buy) private view returns (uint256) {
        uint256 markPx = uint256(PrecompileLib.markPx(perp)) * 10 ** (2 + szDecimals);
        uint256 oraclePx = uint256(PrecompileLib.oraclePx(perp)) * 10 ** (2 + szDecimals);
        return buy ? Math.min(oraclePx, markPx) : Math.max(oraclePx, markPx);
    }

    /// @dev Tracked token `token`'s price now (1e8 × USD), as `_sellSpot` bands a sale of it; 0 when it is not
    ///      tracked any more (then no band holds: the slice counts as unfilled).
    function _spotRefNow(TrackedSpot[] storage spots, uint64 token) private view returns (uint256) {
        uint256 n = spots.length;
        for (uint256 i = 0; i < n; i++) {
            if (spots[i].token == token) return CoreValuation.spotPriceE8(spots[i]);
        }
        return 0;
    }

    /// @notice Marks the slice of `asset` (a perp's order asset id, or a listed spot pair's) in the round out and not
    ///         read yet (the strict round partly out, `walkId` = id + 1, else the lowest unresolved withdrawal from
    ///         `from`) as touched by the leader: the leader ordered on that market, so its fill is read from the
    ///         band alone (review 12). Nothing when no round is out on it. Called on the vault's storage.
    function noteLeaderOrder(
        mapping(uint256 => Withdrawal) storage withdrawals,
        mapping(uint256 => Slice[]) storage slices,
        TrackedSpot[] storage spots,
        uint256 from,
        uint256 next,
        uint256 walkId,
        uint32 asset
    ) external {
        uint256 open;
        if (walkId != 0) {
            open = walkId - 1;
        } else {
            for (open = from; open < next && withdrawals[open].resolved; open++) {}
        }
        if (open >= next || withdrawals[open].resolved) return;
        uint32 low = asset;
        bool spot = asset >= SPOT_ASSET_OFFSET;
        if (spot) {
            uint64 spotIndex = asset - SPOT_ASSET_OFFSET;
            low = 0;
            for (uint256 i = 0; i < spots.length; i++) {
                if (spots[i].spotIndex == spotIndex) low = uint32(spots[i].token);
            }
        }
        Slice[] storage sent = slices[open];
        uint256 n = sent.length;
        for (uint256 i = 0; i < n; i++) {
            uint64 key = sent[i].key;
            if ((key & SPOT_KEY != 0) == spot && uint32(key) == low && key & LEADER_TOUCHED_KEY == 0) {
                sent[i].key = key | LEADER_TOUCHED_KEY;
            }
        }
    }

    /// @dev Unsigned size of a position.
    function _size(int64 szi) private pure returns (uint64) {
        return uint64(szi < 0 ? -szi : szi);
    }

    /// @notice Withdraws `num / den` of the unlocked equity in each HyperCore vault of `vaults`.
    function exitVaults(address[] storage vaults, uint256 num, uint256 den) external {
        _exitVaults(vaults, num, den);
    }

    function _exitVaults(address[] storage vaults, uint256 num, uint256 den) private {
        for (uint256 i = 0; i < vaults.length; i++) {
            _exitVault(vaults[i], num, den);
        }
    }

    /// @dev Closes `c.num / c.den` of the position in perp `asset` (see `closePerp`).
    /// @return notional Notional sent (6 decimals; 0 when flat or the slice is skipped under the exchange minimum).
    /// @return s The order as a `Slice` (the position before, the part closed, the notional).
    function _closePerp(uint32 asset, CloseArgs memory c) private returns (uint256 notional, Slice memory s) {
        uint32 perp = CoreValuation.perpIndex(asset);
        int64 szi = PrecompileLib.position(address(this), perp).szi;
        if (szi == 0) return (0, s);
        uint8 szDecimals = PrecompileLib.perpAssetInfo(perp).szDecimals;
        // Mark and oracle have 6 - szDecimals decimals; × 10^(2 + szDecimals) gives 1e8 × price.
        uint256 markPx = uint256(PrecompileLib.markPx(perp)) * 10 ** (2 + szDecimals);
        // A long is closed by selling, no lower than the higher of oracle and mark minus the band; a short (szi < 0)
        // by buying, no higher than the lower of the two plus the band.
        uint256 ref = markPx;
        if (!c.atMark) {
            uint256 oraclePx = uint256(PrecompileLib.oraclePx(perp)) * 10 ** (2 + szDecimals);
            ref = szi < 0 ? Math.min(oraclePx, markPx) : Math.max(oraclePx, markPx);
        }
        uint64 size = _size(szi);
        s.before = size;
        uint256 part;
        (part, notional) = VaultMath.slice(size, c.num, c.den, ref, 10 ** szDecimals * 100, c.grow);
        if (part == 0) return (0, s);
        _sendClose(
            asset, szi < 0, szi < 0 ? ref * (BPS + c.bandBps) / BPS : ref * (BPS - c.bandBps) / BPS, part, szDecimals
        );
        uint64 key = uint64(asset) | (uint64(szDecimals) << 32) | (szi < 0 ? CLOSE_BUY_KEY : 0);
        s = Slice(key, size, uint64(part), uint64(ref));
    }

    /// @dev Sends a reduce-only IOC for `part` (size units) of perp `asset` at no worse than `limit` (1e8 × price).
    function _sendClose(uint32 asset, bool isBuy, uint256 limit, uint256 part, uint8 szDecimals) private {
        CoreWriterLib.placeLimitOrder(
            asset,
            isBuy,
            roundPrice(limit, PERP_MAX_DECIMALS - szDecimals, isBuy),
            uint64(part * 10 ** (8 - szDecimals)),
            true,
            HLConstants.LIMIT_ORDER_TIF_IOC,
            0
        );
    }

    /// @notice Sells `c.num / c.den` of every tracked spot balance (at no less than `c.bandBps` below its price; a
    ///         slice under the exchange minimum grown to it with `c.grow`, see `_sellSpot`), recording each sale in
    ///         `sent` when `c.record`, and withdraws the same fraction of unlocked HyperCore vault equity. Returns the
    ///         spot notional sent.
    function closeRest(TrackedSpot[] storage spots, address[] storage vaults, CloseArgs memory c, Slice[] storage sent)
        external
        returns (uint256 notional)
    {
        for (uint256 i = 0; i < spots.length; i++) {
            (uint256 part, Slice memory s) = _sellSpot(spots[i], c, 0);
            if (part != 0 && c.record) sent.push(s);
            notional += part;
        }
        _exitVaults(vaults, c.num, c.den);
    }

    /// @notice `closeRest` without a record (the stop).
    function closeRest(TrackedSpot[] storage spots, address[] storage vaults, CloseArgs memory c)
        external
        returns (uint256 notional)
    {
        for (uint256 i = 0; i < spots.length; i++) {
            (uint256 part,) = _sellSpot(spots[i], c, 0);
            notional += part;
        }
        _exitVaults(vaults, c.num, c.den);
    }

    /// @notice Rounds a price (1e8 × human) to a valid HyperCore tick: at most 5 significant figures and at most
    ///         `maxDecimals` decimals. Rounding direction is chosen so the order stays executable.
    function roundPrice(uint256 pxE8, uint8 maxDecimals, bool up) public pure returns (uint64) {
        uint256 unit = 10 ** (8 - maxDecimals);
        uint256 digits = Math.log10(pxE8) + 1;
        if (digits > 5) unit = Math.max(unit, 10 ** (digits - 5));
        uint256 rounded = pxE8 / unit * unit;
        if (up && rounded < pxE8) rounded += unit;
        return uint64(rounded);
    }

    /// @notice `OpenVault.sellUntrackedSpot`: sells UNTRACKED_STEP_BPS of spot token `token` (market `spotIndex`) on
    ///         its book, at most once per EMERGENCY_STEP_DELAY per token (`closedAt`, by 10000 + spot index): an
    ///         untracked token after a stop (`stoppedAt`, 0 while running), a tracked one whose perp oracle cannot be
    ///         read, or any tracked one a day after the stop. Reverts `NothingToClose` if nothing was offered; returns
    ///         the notional.
    function sellOffList(
        TrackedSpot[] storage spots,
        mapping(uint64 => bool) storage isTracked,
        mapping(uint32 => uint64) storage closedAt,
        mapping(uint64 => uint256) storage peakPx,
        uint64 token,
        uint64 spotIndex,
        uint256 stoppedAt,
        uint256 bandBps
    ) external returns (uint256 sold) {
        if (CoreValuation.spotToken(spotIndex) != token) revert IOpenVault.SpotMismatch(token, spotIndex);
        if (isTracked[token]) {
            if (!_oracleLost(spots, token) && (stoppedAt == 0 || block.timestamp < stoppedAt + 1 days)) {
                revert IOpenVault.SpotMismatch(token, spotIndex);
            }
        } else if (stoppedAt == 0) {
            revert IOpenVault.NotEmergency();
        }
        uint32 asset = uint32(SPOT_ASSET_OFFSET + spotIndex);
        uint256 last = closedAt[asset];
        if (last != 0 && block.timestamp < last + EMERGENCY_STEP_DELAY) {
            revert IOpenVault.NotReady(last + EMERGENCY_STEP_DELAY);
        }
        closedAt[asset] = uint64(block.timestamp);
        sold = _sellUntracked(peakPx, token, spotIndex, UNTRACKED_STEP_BPS, BPS, bandBps);
        if (sold == 0) revert IOpenVault.NothingToClose();
    }

    /// @dev Whether tracked token `token`'s perp oracle cannot be read now.
    function _oracleLost(TrackedSpot[] storage spots, uint64 token) private view returns (bool) {
        for (uint256 i = 0; i < spots.length; i++) {
            if (spots[i].token == token) return CoreValuation.tryOracleE8(spots[i].oracle - 1) == 0;
        }
        return false;
    }

    /// @dev Sells `num / den` of a spot token on its book (IOC, `bandBps` under the highest spot price seen for it,
    ///      `peakPx`, which this raises to the price now). The NAV values an untracked token at zero, so whatever it
    ///      fetches is a gain for the depositors; the ratchet keeps a book pushed down for a moment from buying it
    ///      cheap.
    function _sellUntracked(
        mapping(uint64 => uint256) storage peakPx,
        uint64 token,
        uint64 spotIndex,
        uint256 num,
        uint256 den,
        uint256 bandBps
    ) private returns (uint256 notional) {
        uint256 px = PrecompileLib.normalizedSpotPx(spotIndex);
        if (px > peakPx[token]) peakPx[token] = px;
        PrecompileLib.TokenInfo memory info = PrecompileLib.tokenInfo(token);
        (notional,) = _sellSpot(
            TrackedSpot(token, spotIndex, 0, info.szDecimals, info.weiDecimals),
            CloseArgs(num, den, bandBps, false, false, 0, false),
            peakPx[token]
        );
    }

    /// @dev Sells `c.num / c.den` of `spot`'s balance in whole lots at no less than `c.bandBps` under its price. A
    ///      slice under the exchange minimum is skipped, or with `c.grow` (the stop) grown to the minimum in whole
    ///      lots, at most the balance's whole lots; a balance whose whole lots are worth less than the minimum sends
    ///      nothing either way (`CoreValuation` `unsellable`: no order can take it).
    /// @param floorPx Price (1e8 × USD) the limit is banded under when above the token's price now.
    /// @return notional Notional sent (6 decimals), at the token's price.
    /// @return s The sale as a `Slice` (the balance before, in wei, the part sold, the notional).
    function _sellSpot(TrackedSpot memory spot, CloseArgs memory c, uint256 floorPx)
        private
        returns (uint256 notional, Slice memory s)
    {
        uint64 balance = PrecompileLib.spotBalance(address(this), spot.token).total;
        if (balance == 0) return (0, s);
        uint256 part = _wholeLots(spot, Math.min(Math.mulDiv(balance, c.num, c.den), balance));
        if (part == 0 && !c.grow) return (0, s);

        // No price (the oracle cannot be read): nothing is sold, as nothing is valued.
        uint256 px = Math.max(CoreValuation.spotPriceE8(spot), floorPx);
        if (px == 0) return (0, s);
        (part, notional) = _spotSlice(spot, part, balance, px, c.grow);
        if (part == 0) return (0, s);
        _sendSale(spot, px * (BPS - c.bandBps) / BPS, part);
        s = Slice(SPOT_KEY | spot.token | (uint64(spot.weiDecimals) << 32), balance, uint64(part), uint64(px));
    }

    /// @dev `wei_` rounded down to whole lots (10^(weiDecimals - szDecimals) wei) of `spot`'s token.
    function _wholeLots(TrackedSpot memory spot, uint256 wei_) private pure returns (uint256) {
        uint256 lot = 10 ** (spot.weiDecimals - spot.szDecimals);
        return wei_ / lot * lot;
    }

    /// @dev The `part` (wei, whole lots) of a balance of `balance` wei of `spot`'s token a sale orders at `px`, and its
    ///      notional (6 decimals): the slice itself when it reaches the exchange minimum, else with `atLeastMinimum`
    ///      the minimum in whole lots rounded up (at most the whole lots held), else nothing. (0, 0) when nothing
    ///      reaches the minimum.
    function _spotSlice(TrackedSpot memory spot, uint256 part, uint256 balance, uint256 px, bool atLeastMinimum)
        private
        pure
        returns (uint256, uint256)
    {
        uint256 unit = 10 ** (spot.weiDecimals + 2);
        uint256 notional = Math.mulDiv(part, px, unit);
        if (notional >= MIN_ORDER_USD) return (part, notional);
        if (!atLeastMinimum) return (0, 0);
        uint256 lot = 10 ** (spot.weiDecimals - spot.szDecimals);
        part = Math.min(
            Math.ceilDiv(Math.mulDiv(MIN_ORDER_USD, unit, px, Math.Rounding.Ceil), lot) * lot, _wholeLots(spot, balance)
        );
        notional = Math.mulDiv(part, px, unit);
        return notional >= MIN_ORDER_USD ? (part, notional) : (0, 0);
    }

    /// @dev Sends an IOC selling `part` (wei) of `spot`'s token at no less than `limit` (1e8 × price).
    function _sendSale(TrackedSpot memory spot, uint256 limit, uint256 part) private {
        CoreWriterLib.placeLimitOrder(
            uint32(SPOT_ASSET_OFFSET + spot.spotIndex),
            false,
            roundPrice(limit, SPOT_MAX_DECIMALS - spot.szDecimals, false),
            uint64(part * 1e8 / 10 ** spot.weiDecimals),
            false,
            HLConstants.LIMIT_ORDER_TIF_IOC,
            0
        );
    }

    /// @dev Withdraws `num / den` of the vault's unlocked equity in HyperCore vault `vault` (to its perp balance),
    ///      leaving at least VAULT_LEAVE_BPS of it or MIN_VAULT_LEAVE: HyperCore runs the transfer about 4 s after
    ///      the block and refuses one above the equity of that moment, or one that leaves between nothing and $5
    ///      (knowledge V6, V7: an exit of the exact equity was refused 12 times of 12), while a vault with positions
    ///      moves its equity every second (review 10, R10-2: a stopped vault's exit never ran, and `distribute` stayed
    ///      at `PositionsOpen`). What stays is under the exchange minimum after a step or two (0.1% of 100,000 is 100,
    ///      the next step leaves 6), so the distribution starts; the last few USD stay in the vault.
    function _exitVault(address vault, uint256 num, uint256 den) private {
        PrecompileLib.UserVaultEquity memory equity = PrecompileLib.userVaultEquity(address(this), vault);
        // Locked equity (e.g. HLP for 4 days after a deposit) stays; it is paid from free margin instead.
        if (equity.equity == 0 || uint64(block.timestamp) * 1000 <= equity.lockedUntilTimestamp) return;
        uint256 total = equity.equity;
        uint256 part = Math.min(Math.mulDiv(total, num, den), total);
        uint256 leave = Math.max(total * VAULT_LEAVE_BPS / BPS, MIN_VAULT_LEAVE);
        if (part + leave > total) part = total > leave ? total - leave : 0;
        if (part == 0) return;
        CoreWriterLib.vaultTransfer(vault, false, uint64(part));
    }
}
