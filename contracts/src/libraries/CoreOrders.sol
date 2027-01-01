// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

import {CoreWriterLib} from "@hyper-evm-lib/src/CoreWriterLib.sol";
import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";

import {IClosingBands, IOpenVault} from "../interfaces/IOpenVault.sol";
import {
    BPS,
    EMERGENCY_STEP_DELAY,
    HIP3_ASSET_OFFSET,
    MIN_ORDER_USD,
    SPOT_ASSET_OFFSET,
    UNTRACKED_PEAK_DECAY_BPS,
    UNTRACKED_STEP_BPS
} from "../types/Constants.sol";
import {CloseArgs, CloseResult, Closed, RoundWalk, TrackedSpot} from "../types/VaultTypes.sol";
import {CoreValuation} from "./CoreValuation.sol";
import {VaultMath} from "./VaultMath.sol";

/// @title CoreOrders
/// @notice Orders the vault sends to HyperCore by itself: closing a fraction of positions (for withdrawals and the
///         emergency stop: a withdrawal's closing rounds), the sales of `sellUntrackedSpot`, and the price band
///         checks of strict-mode orders.
///         CoreWriter prices and sizes are 1e8 × the human value.
/// @dev External library: runs via DELEGATECALL, so CoreWriter actions are sent from the vault's address.
library CoreOrders {
    /// @dev Perp prices have at most 6 - szDecimals decimals (Hyperliquid tick rules).
    uint8 internal constant PERP_MAX_DECIMALS = 6;
    /// @dev Spot prices have at most 8 - szDecimals decimals (Hyperliquid tick rules).
    uint8 internal constant SPOT_MAX_DECIMALS = 8;
    /// @dev Most markets one call of a closing round or of a stop step looks at, whether it sends them an order or not
    ///      (a held perp costs four precompile reads): with OpenVaultBase.CLOSES_PER_CALL orders the call fits a small
    ///      block whatever the active set holds.
    uint256 internal constant MARKETS_PER_CALL = 16;
    /// @dev Share of a HyperCore vault's equity an exit leaves in it (see `_exitVault`).
    uint256 internal constant VAULT_LEAVE_BPS = 10;
    /// @dev The least an exit leaves in a HyperCore vault (USDC, 6 decimals): a dollar over the $5 HyperCore wants
    ///      left, for the drift between the block and the transfer (see `_exitVault`).
    uint256 internal constant MIN_VAULT_LEAVE = 6e6;

    /// @notice Strict-mode order check: the limit within `bandBps` of `oracleAsset`'s oracle (HIP-3: of the mark,
    ///         `requireInHip3Band`) and `notional` at most `maxNotionalBps` of `nav` (`OrderTooLarge`; 0 for a
    ///         reduce-only order).
    /// @return maxNotional The cap, `maxNotionalBps` of the NAV (6 decimals); the trading fee is charged on at most it.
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

    /// @notice HIP-3 perps: reverts unless `limitPx` is within `bandBps` of the mark (`PriceOutOfBand`) and the mark
    ///         within `bandBps` of the oracle (`MarkOffOracle`). The dex deployer posts the oracle with no per-update
    ///         limit (knowledge H1, H2), so both the oracle and the book must move to move the band.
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

    /// @notice Reverts `PriceOutOfBand` unless `limitPx` (1e8 × price) is within `bandBps` of the perp's oracle.
    function requireInBand(uint32 asset, uint64 limitPx, uint256 bandBps) public view {
        uint256 oraclePx = CoreValuation.oracleE8(asset);
        uint256 low = oraclePx * (BPS - bandBps) / BPS;
        uint256 high = oraclePx * (BPS + bandBps) / BPS;
        if (limitPx < low || limitPx > high) revert IOpenVault.PriceOutOfBand(limitPx, oraclePx);
    }

    /// @notice Closes `c.num / c.den` of the vault's position in perp `asset` with a reduce-only IOC, at no worse than
    ///         the market's band past both the oracle and the mark.
    /// @return The notional sent (6 decimals) and `c.need` less the estimate of what the close frees.
    function closePerp(uint32 asset, CloseArgs memory c) external returns (Closed memory) {
        uint256 notional = _closePerp(asset, c);
        return Closed(notional, c.need);
    }

    /// @notice One call of a closing round (Strict mode): closes `c.num / c.den` of each perp in `perps`, then sells
    ///         the same fraction of each token in `spots`, in list order from where the last call stopped (`walk`).
    ///         Stops after `c.max` orders or MARKETS_PER_CALL markets looked at and records where. The caller keeps
    ///         one round partly sent at a time and must not shrink the lists meanwhile (`prune` waits).
    /// @return r The notional sent (6 decimals) and whether the round is done.
    function closeRound(uint32[] storage perps, TrackedSpot[] storage spots, RoundWalk storage walk, CloseArgs memory c)
        external
        returns (CloseResult memory r)
    {
        RoundWalk memory w = walk;
        bool resumed = w.fraction != 0;
        if (resumed) c.need = w.need;
        else w.fraction = uint128(c.num);
        uint256 left = c.max;
        uint256 looks = MARKETS_PER_CALL;
        for (uint256 n = perps.length; w.perps < n; w.perps++) {
            if (left == 0 || looks == 0) return _pause(walk, w, r, c.need);
            looks--;
            uint256 part = _closePerp(perps[w.perps], c);
            if (part != 0) left--;
            r.notional += part;
        }
        for (uint256 n = spots.length; w.spots < n; w.spots++) {
            if (left == 0 || looks == 0) return _pause(walk, w, r, c.need);
            looks--;
            uint256 part = _sellSpot(spots[w.spots], c, 0);
            if (part != 0) left--;
            r.notional += part;
        }
        if (resumed) _record(walk, RoundWalk(0, 0, 0, 0));
        r.done = true;
    }

    /// @dev Records where a closing round stopped and what it still has to free, for its next call.
    function _pause(RoundWalk storage walk, RoundWalk memory w, CloseResult memory r, uint256 need)
        private
        returns (CloseResult memory)
    {
        w.need = uint64(Math.min(need, type(uint64).max));
        _record(walk, w);
        return r;
    }

    /// @dev Writes `w` to `walk` (one slot).
    function _record(RoundWalk storage walk, RoundWalk memory w) private {
        (walk.fraction, walk.perps, walk.spots, walk.need) = (w.fraction, w.perps, w.spots, w.need);
    }

    /// @notice One step of the stop (Strict mode): closes all of each perp in `perps` and sells all of each token in
    ///         `spots` not closed within `delay` (`closedAt`, by asset id; tokens by 10000 + spot index), with
    ///         reduce-only IOCs within `c.bandBps`. Stops after `c.max` orders or MARKETS_PER_CALL due markets; the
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
            uint256 part = _closePerp(asset, c);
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
            uint256 part = _sellSpot(spot, c, 0);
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

    /// @dev Closes `c.num / c.den` of the position in perp `asset` (see `closePerp`). Returns the notional sent (6
    ///      decimals; 0 when flat or the slice is skipped under the exchange minimum). Takes the margin the close
    ///      frees (the notional over the position's leverage) off `c.need`.
    function _closePerp(uint32 asset, CloseArgs memory c) private returns (uint256 notional) {
        uint32 perp = CoreValuation.perpIndex(asset);
        PrecompileLib.Position memory position = PrecompileLib.position(address(this), perp);
        int64 szi = position.szi;
        if (szi == 0) return 0;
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
        uint256 part;
        (part, notional) = VaultMath.slice(_size(szi), c.num, c.den, ref, 10 ** szDecimals * 100, c.grow && c.need != 0);
        if (part == 0) return 0;
        _free(c, notional / Math.max(position.leverage, 1));
        uint256 band = _band(c, asset);
        _sendClose(asset, szi < 0, szi < 0 ? ref * (BPS + band) / BPS : ref * (BPS - band) / BPS, part, szDecimals);
    }

    /// @dev Takes `freed`, what an order is estimated to free, off what the walk still has to (`c.need`).
    function _free(CloseArgs memory c, uint256 freed) private pure {
        c.need -= Math.min(c.need, freed);
    }

    /// @dev The price band of a close on `asset`: the market's closing band (`c.bands`, the VaultFactory) for a
    ///      withdrawal's round, `c.bandBps` for the stop.
    function _band(CloseArgs memory c, uint32 asset) private view returns (uint256) {
        return c.bands == address(0) ? c.bandBps : IClosingBands(c.bands).closeBps(asset);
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

    /// @notice Sells `c.num / c.den` of every tracked spot balance (see `_sellSpot`) and withdraws the same fraction
    ///         of the unlocked equity in each HyperCore vault of `vaults`.
    /// @return r The spot notional sent (6 decimals) and what `c.need` still had to free after it.
    function closeRest(TrackedSpot[] storage spots, address[] storage vaults, CloseArgs memory c)
        external
        returns (Closed memory r)
    {
        for (uint256 i = 0; i < spots.length; i++) {
            r.notional += _sellSpot(spots[i], c, 0);
        }
        _exitVaults(vaults, c.num, c.den);
        r.freed = c.need;
    }

    /// @notice Rounds a price (1e8 × human) to a valid HyperCore tick: at most 5 significant figures and at most
    ///         `maxDecimals` decimals, down or (`up`) up.
    function roundPrice(uint256 pxE8, uint8 maxDecimals, bool up) public pure returns (uint64) {
        uint256 unit = 10 ** (8 - maxDecimals);
        uint256 digits = Math.log10(pxE8) + 1;
        if (digits > 5) unit = Math.max(unit, 10 ** (digits - 5));
        uint256 rounded = pxE8 / unit * unit;
        if (up && rounded < pxE8) rounded += unit;
        return uint64(rounded);
    }

    /// @notice `OpenVault.sellUntrackedSpot`: sells UNTRACKED_STEP_BPS of token `token` (market `spotIndex`) on its
    ///         book, at most once per EMERGENCY_STEP_DELAY per token (`closedAt`): an untracked token after a stop
    ///         (`stoppedAt`, 0 while running), a tracked one whose perp oracle cannot be read, or any tracked one a day
    ///         after the stop. Reverts `SpotMismatch`, `NotEmergency`, `NotReady` or `NothingToClose` (nothing sold).
    /// @return sold The notional sent (6 decimals).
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
    ///      `peakPx`, which this raises to the price now, or else lowers by UNTRACKED_PEAK_DECAY_BPS). The NAV values an
    ///      untracked token at zero, so whatever it fetches is a gain for the depositors; the floor keeps a book pushed
    ///      down for a moment from buying it cheap, and its decay lets the sales follow a real fall (R19-2).
    function _sellUntracked(
        mapping(uint64 => uint256) storage peakPx,
        uint64 token,
        uint64 spotIndex,
        uint256 num,
        uint256 den,
        uint256 bandBps
    ) private returns (uint256 notional) {
        uint256 px = PrecompileLib.normalizedSpotPx(spotIndex);
        peakPx[token] = Math.max(px, peakPx[token] * (BPS - UNTRACKED_PEAK_DECAY_BPS) / BPS);
        PrecompileLib.TokenInfo memory info = PrecompileLib.tokenInfo(token);
        notional = _sellSpot(
            TrackedSpot(token, spotIndex, 0, info.szDecimals, info.weiDecimals),
            CloseArgs(num, den, bandBps, address(0), false, 0, false, 0),
            peakPx[token]
        );
    }

    /// @dev Sells `c.num / c.den` of `spot`'s balance in whole lots at no less than the market's band under its price.
    ///      A slice under the exchange minimum is skipped, or with `c.grow` grown to the minimum in whole lots, at most
    ///      the balance's whole lots; a balance whose whole lots are worth less than the minimum sends nothing either
    ///      way (`CoreValuation` `unsellable`: no order can take it).
    /// @param floorPx Price (1e8 × USD) the limit is banded under when above the token's price now.
    /// @return notional Notional sent (6 decimals), at the token's price.
    function _sellSpot(TrackedSpot memory spot, CloseArgs memory c, uint256 floorPx)
        private
        returns (uint256 notional)
    {
        uint64 balance = PrecompileLib.spotBalance(address(this), spot.token).total;
        if (balance == 0) return 0;
        uint256 part = _wholeLots(spot, Math.min(Math.mulDiv(balance, c.num, c.den), balance));
        bool grow = c.grow && c.need != 0;
        if (part == 0 && !grow) return 0;

        // No price (the oracle cannot be read): nothing is sold, as nothing is valued.
        uint256 px = Math.max(CoreValuation.spotPriceE8(spot), floorPx);
        if (px == 0) return 0;
        (part, notional) = _spotSlice(spot, part, balance, px, grow);
        if (part == 0) return 0;
        _free(c, notional);
        uint256 band = _band(c, uint32(SPOT_ASSET_OFFSET + spot.spotIndex));
        _sendSale(spot, px * (BPS - band) / BPS, part);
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
    ///      (knowledge V6, V7), while a vault with positions moves its equity every second. What stays is under the
    ///      exchange minimum after a step or two, so the distribution can start; the last few USD stay in the vault.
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
