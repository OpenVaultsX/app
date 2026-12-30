// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";

import {CoreWriterLib} from "@hyper-evm-lib/src/CoreWriterLib.sol";
import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";

import {IOpenVault} from "../interfaces/IOpenVault.sol";
import {
    BPS,
    EMERGENCY_STEP_DELAY,
    HIP3_ASSET_OFFSET,
    MIN_ORDER_USD,
    SPOT_ASSET_OFFSET,
    UNTRACKED_STEP_BPS
} from "../types/Constants.sol";
import {CloseArgs, CloseCost, CloseResult, RoundWalk, TrackedSpot} from "../types/VaultTypes.sol";
import {CoreValuation} from "./CoreValuation.sol";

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
        maxNotional = nav > 0 ? uint256(nav) * maxNotionalBps / BPS : 0;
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

    /// @notice Closes `num / den` of the vault's position in perp `asset` with a reduce-only IOC order, at no worse
    ///         than `bandBps` past both the oracle and the mark price (the NAV values positions at the mark, so the
    ///         close costs at most `bandBps` of what it was counted at). Returns the notional sent (6 decimals).
    /// @param need With a value above 0, close at least the exchange minimum (or the whole position if smaller)
    ///        instead of skipping a slice below it, so a shortfall of a few dollars cannot get stuck
    ///        (`CloseArgs.need`: the caller passes what is still missing, or type(uint256).max to close everything).
    /// @param atMark Price off the mark alone: a stopped vault whose closes the oracle kept from filling for long.
    function closePerp(uint32 asset, uint256 num, uint256 den, uint256 bandBps, uint256 need, bool atMark)
        external
        returns (uint256 notional)
    {
        (notional,,,) = _closePerp(asset, CloseArgs(num, den, bandBps, need, atMark, 1, 0));
    }

    /// @notice One call of a closing round (Strict mode) of withdrawal `id`: closes `c.num / c.den` of each perp in
    ///         `perps`, then sells the same fraction of each spot token in `spots`, in list order, from where the
    ///         round's last call stopped (`walk`; a round's first call starts at the top). It stops after its `c.max`-th
    ///         order or once it has looked at MARKETS_PER_CALL markets and records where (`walk`, one storage write
    ///         per call); a market with nothing to send (flat, empty, or a slice under the exchange minimum) costs its
    ///         reads and no order. A slice under the minimum is grown to it only while the round's orders so far
    ///         (`walk.sent`, over all its calls) are short of `c.need` (review 6: a retry round for a shortfall of a
    ///         few USD grows one slice, not one of every asset), and only from walk index (`c.round` − 2) mod the
    ///         markets walked on (review 7: the asset first in line changes every round, so one whose grown slice
    ///         never fills does not hold a shortfall another could pay). The caller keeps one round partly sent at a time and
    ///         `prune` waits for it, so the lists only grow meanwhile and each market is walked once. For each market it sends an order to it adds
    ///         what the order adds at this block's prices (`expected`; token sales also to `sold`) and swaps, in
    ///         `positions`, the hash of what the market holds now for what it holds once the order fills (the vault
    ///         records the hash of every position and balance at the baseline, so a fill of anything else between
    ///         the baseline and the walk still shows at the settlement), so a round spread over calls is measured as
    ///         one: when `measured` (a first round being measured) it adds them to `hold`, counts a call that sent in
    ///         `hold.closeSends` (OpenVaultBase.closeSends at the baseline plus the round's sending calls, as the vault
    ///         counts each of them once: any other close since leaves the vault's count ahead) and, once the round is
    ///         out, records its last block (`sentBlock`; 0 if no call sent anything: nothing to charge).
    function closeRound(
        uint32[] storage perps,
        TrackedSpot[] storage spots,
        RoundWalk storage walk,
        uint256 id,
        CloseArgs memory c,
        CloseCost storage hold,
        bool measured
    ) external returns (CloseResult memory r) {
        r = _closeRound(perps, spots, walk, id, c);
        if (!measured) return r;
        hold.expected += SafeCast.toInt128(r.expected);
        hold.sold += SafeCast.toUint120(r.sold);
        unchecked {
            hold.positions = bytes32(uint256(hold.positions) + uint256(r.positions));
        }
        if (r.sent) (hold.sent, hold.closeSends) = (true, hold.closeSends + 1);
        if (r.perpSent) hold.perpSent = true;
        // Out in full: measured from the next block on.
        if (r.done) hold.sentBlock = hold.sent ? uint64(block.number) : 0;
    }

    function _closeRound(
        uint32[] storage perps,
        TrackedSpot[] storage spots,
        RoundWalk storage walk,
        uint256 id,
        CloseArgs memory c
    ) private returns (CloseResult memory r) {
        RoundWalk memory w = walk;
        bool resumed = w.id != 0;
        if (w.id != id + 1) (w.id, w.perps, w.spots, w.sent) = (uint128(id + 1), 0, 0, 0);
        // What the round still has to send: its need less what its earlier calls sent. Slices under the minimum are
        // grown to it from walk index `from` on (review 7: it rotates with the round, so an asset whose grown slice
        // never fills does not take the need every round while an asset behind it could pay).
        uint256 need = _left(c.need, w.sent);
        uint256 from = _growFrom(c.round, perps.length + spots.length);
        uint256 left = c.max;
        uint256 looks = MARKETS_PER_CALL;
        for (uint256 n = perps.length; w.perps < n; w.perps++) {
            if (left == 0 || looks == 0) return _pause(walk, w, r);
            looks--;
            uint32 asset = perps[w.perps];
            c.need = w.perps >= from ? need : 0;
            (uint256 part, int256 gain, int64 size, int64 before) = _closePerp(asset, c);
            if (part != 0) {
                left--;
                (w.sent, need) = (_add(w.sent, part), _left(need, part));
                (r.sent, r.perpSent) = (true, true);
                // What its order moves: the position it read now for the one it leaves.
                unchecked {
                    r.positions =
                        bytes32(uint256(r.positions) + _positionKey(asset, size) - _positionKey(asset, before));
                }
            }
            r.notional += part;
            r.expected += gain;
        }
        for (uint256 n = spots.length; w.spots < n; w.spots++) {
            if (left == 0 || looks == 0) return _pause(walk, w, r);
            looks--;
            TrackedSpot memory spot = spots[w.spots];
            c.need = perps.length + w.spots >= from ? need : 0;
            (uint256 part, uint64 balance, uint64 before) = _sellSpot(spot, c, 0);
            if (part != 0) {
                left--;
                (w.sent, need) = (_add(w.sent, part), _left(need, part));
                r.sent = true;
                uint32 market = uint32(SPOT_ASSET_OFFSET + spot.spotIndex);
                unchecked {
                    r.positions =
                        bytes32(uint256(r.positions) + _balanceKey(market, balance) - _balanceKey(market, before));
                }
            }
            r.notional += part;
            // A sale at the oracle adds its notional to spot USDC.
            r.expected += int256(part);
            r.sold += part;
        }
        if (resumed) _record(walk, RoundWalk(0, 0, 0, 0));
        r.done = true;
    }

    /// @dev Records where a closing round stopped, and what it sent so far, for its next call.
    function _pause(RoundWalk storage walk, RoundWalk memory w, CloseResult memory r)
        private
        returns (CloseResult memory)
    {
        _record(walk, w);
        return r;
    }

    /// @dev Writes `w` to `walk` (one slot).
    function _record(RoundWalk storage walk, RoundWalk memory w) private {
        (walk.id, walk.perps, walk.spots, walk.sent) = (w.id, w.perps, w.spots, w.sent);
    }

    /// @dev `sent` plus `notional` (6 decimals), saturating at the field's size.
    function _add(uint64 sent, uint256 notional) private pure returns (uint64) {
        return uint64(Math.min(uint256(sent) + notional, type(uint64).max));
    }

    /// @dev What is left of `need` after `sent` (0 once covered).
    function _left(uint256 need, uint256 sent) private pure returns (uint256) {
        return need > sent ? need - sent : 0;
    }

    /// @dev Walk index (perps, then tokens) a retry round's growth of slices under the minimum starts at: the first
    ///      retry round (2) at the top, each later round one further, round about the `n` markets walked. 0 for a
    ///      first round and the stop (`round` 0 or 1), which grow nothing or everything.
    function _growFrom(uint256 round, uint256 n) private pure returns (uint256) {
        return round > 1 && n != 0 ? (round - 2) % n : 0;
    }

    /// @notice Whether market `asset` (spot tokens as 10000 + spot index) has been walked in the round withdrawal `id`
    ///         has partly sent (`walk`; false for any other withdrawal).
    function walked(
        uint32[] storage perps,
        TrackedSpot[] storage spots,
        RoundWalk storage walk,
        uint256 id,
        uint32 asset
    ) external view returns (bool) {
        if (walk.id != id + 1) return false;
        if (asset >= SPOT_ASSET_OFFSET && asset < HIP3_ASSET_OFFSET) {
            for (uint256 i = 0; i < walk.spots; i++) {
                if (SPOT_ASSET_OFFSET + spots[i].spotIndex == asset) return true;
            }
            return false;
        }
        for (uint256 i = 0; i < walk.perps; i++) {
            if (perps[i] == asset) return true;
        }
        return false;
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
            (uint256 part,,,) = _closePerp(asset, c);
            if (part != 0) (left, c.need) = (left - 1, _left(c.need, part));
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
            (uint256 part,,) = _sellSpot(spot, c, 0);
            if (part != 0) (left, c.need) = (left - 1, _left(c.need, part));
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

    /// @notice Sum of hashes of every perp position in `perps` and every balance of the tokens in `spots` now,
    ///         comparable with the sum of `closeRound`'s over a round.
    function positionsHash(uint32[] storage perps, TrackedSpot[] storage spots)
        external
        view
        returns (bytes32 positions)
    {
        uint256 sum;
        uint256 n = perps.length;
        for (uint256 i = 0; i < n; i++) {
            uint32 asset = perps[i];
            uint256 key = _positionKey(asset, PrecompileLib.position(address(this), CoreValuation.perpIndex(asset)).szi);
            unchecked {
                sum += key;
            }
        }
        n = spots.length;
        for (uint256 i = 0; i < n; i++) {
            TrackedSpot memory spot = spots[i];
            uint256 key = _balanceKey(
                uint32(SPOT_ASSET_OFFSET + spot.spotIndex), PrecompileLib.spotBalance(address(this), spot.token).total
            );
            unchecked {
                sum += key;
            }
        }
        positions = bytes32(sum);
    }

    /// @dev Summand of position `size` of `asset` in a positions hash. A sum, so the order of the list does not
    ///      matter, and a flat position adds nothing, so neither does pruning one (`prune` takes only flat markets).
    function _positionKey(uint32 asset, int64 size) private pure returns (uint256) {
        return size == 0 ? 0 : uint256(keccak256(abi.encode(asset, size)));
    }

    /// @dev Summand of token balance `balance` (wei) of spot market `asset` in a positions hash, as `_positionKey`.
    function _balanceKey(uint32 asset, uint64 balance) private pure returns (uint256) {
        return balance == 0 ? 0 : uint256(keccak256(abi.encode(asset, balance)));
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
    /// @return expected Realised USD it adds at the mark: + for a sale, - for a buy.
    /// @return left Position size once it fills (the size now if nothing is sent).
    /// @return before Position size now (as of the block's start).
    function _closePerp(uint32 asset, CloseArgs memory c)
        private
        returns (uint256 notional, int256 expected, int64 left, int64 before)
    {
        uint32 perp = CoreValuation.perpIndex(asset);
        left = PrecompileLib.position(address(this), perp).szi;
        before = left;
        if (left == 0) return (0, 0, 0, 0);
        uint8 szDecimals = PrecompileLib.perpAssetInfo(perp).szDecimals;
        // Mark and oracle have 6 - szDecimals decimals; × 10^(2 + szDecimals) gives 1e8 × price.
        uint256 markPx = uint256(PrecompileLib.markPx(perp)) * 10 ** (2 + szDecimals);
        // A long is closed by selling, no lower than the higher of oracle and mark minus the band; a short (left < 0)
        // by buying, no higher than the lower of the two plus the band.
        uint256 ref = markPx;
        if (!c.atMark) {
            uint256 oraclePx = uint256(PrecompileLib.oraclePx(perp)) * 10 ** (2 + szDecimals);
            ref = left < 0 ? Math.min(oraclePx, markPx) : Math.max(oraclePx, markPx);
        }
        uint256 part;
        (part, notional) =
            _slice(uint256(uint64(left < 0 ? -left : left)), c.num, c.den, ref, 10 ** szDecimals * 100, c.need != 0);
        if (part == 0) return (0, 0, left, before);
        _sendClose(
            asset, left < 0, left < 0 ? ref * (BPS + c.bandBps) / BPS : ref * (BPS - c.bandBps) / BPS, part, szDecimals
        );
        // The NAV valued the position at the mark (knowledge M2): selling at it adds part × mark to realised USD.
        int256 value = int256(Math.mulDiv(part, markPx, 10 ** szDecimals * 100));
        (expected, left) = left < 0 ? (-value, left + int64(uint64(part))) : (value, left - int64(uint64(part)));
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

    /// @notice Sells `num / den` of every tracked spot balance (at no less than `bandBps` below its price; a slice
    ///         under the exchange minimum grown to it while the sales so far are short of `need`, see `_sellSpot` and
    ///         `CloseArgs.need`) and withdraws the same fraction of unlocked HyperCore vault equity. Returns the spot
    ///         notional sent.
    function closeRest(
        TrackedSpot[] storage spots,
        address[] storage vaults,
        uint256 num,
        uint256 den,
        uint256 bandBps,
        uint256 need
    ) external returns (uint256 notional) {
        CloseArgs memory c = CloseArgs(num, den, bandBps, need, false, 0, 0);
        for (uint256 i = 0; i < spots.length; i++) {
            (uint256 part,,) = _sellSpot(spots[i], c, 0);
            (notional, c.need) = (notional + part, _left(c.need, part));
        }
        _exitVaults(vaults, num, den);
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

    /// @dev `num / den` of a position of `size`, and its notional (part × px / unit = USD with 6 decimals). A slice
    ///      below the exchange minimum is dropped, or with `atLeastMinimum` grown to it (at most the whole position).
    function _slice(uint256 size, uint256 num, uint256 den, uint256 px, uint256 unit, bool atLeastMinimum)
        private
        pure
        returns (uint256 part, uint256 notional)
    {
        part = Math.min(Math.mulDiv(size, num, den), size);
        notional = Math.mulDiv(part, px, unit);
        if (notional >= MIN_ORDER_USD) return (part, notional);
        if (!atLeastMinimum) return (0, 0);
        part = Math.min(Math.mulDiv(MIN_ORDER_USD, unit, px, Math.Rounding.Ceil), size);
        notional = Math.mulDiv(part, px, unit);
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
        (notional,,) = _sellSpot(
            TrackedSpot(token, spotIndex, 0, info.szDecimals, info.weiDecimals),
            CloseArgs(num, den, bandBps, 0, false, 0, 0),
            peakPx[token]
        );
    }

    /// @dev Sells `c.num / c.den` of `spot`'s balance in whole lots at no less than `c.bandBps` under its price. A
    ///      slice under the exchange minimum is skipped, or while the round still has notional to send (`c.need`, a
    ///      retry round, as `_slice` does for a perp) grown to the minimum in whole lots, at most the
    ///      balance's whole lots; a balance whose whole lots are worth less than the minimum sends nothing either way
    ///      (`CoreValuation.unsellable`: no order can take it). Review 4's residual: without the growth a shortfall
    ///      under 10 USD against a sellable token balance (a first round's IOC sale that did not fill) sent nothing
    ///      round after round, until the leader's own sale or the overdue stop.
    /// @param floorPx Price (1e8 × USD) the limit is banded under when above the token's price now.
    /// @return notional Notional sent (6 decimals), at the token's price.
    /// @return left The token balance (wei) once the sale fills in full (the balance now if nothing is sent).
    /// @return before The token balance now (wei, as of the block's start).
    function _sellSpot(TrackedSpot memory spot, CloseArgs memory c, uint256 floorPx)
        private
        returns (uint256 notional, uint64 left, uint64 before)
    {
        left = PrecompileLib.spotBalance(address(this), spot.token).total;
        before = left;
        if (left == 0) return (0, 0, 0);
        bool grow = c.need != 0;
        uint256 part = _wholeLots(spot, Math.min(Math.mulDiv(left, c.num, c.den), left));
        if (part == 0 && !grow) return (0, left, before);

        // No price (the oracle cannot be read): nothing is sold, as nothing is valued.
        uint256 px = Math.max(CoreValuation.spotPriceE8(spot), floorPx);
        if (px == 0) return (0, left, before);
        (part, notional) = _spotSlice(spot, part, left, px, grow);
        if (part == 0) return (0, left, before);
        _sendSale(spot, px * (BPS - c.bandBps) / BPS, part);
        left -= uint64(part);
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

    /// @dev Withdraws `num / den` of the vault's unlocked equity in HyperCore vault `vault` (to its perp balance).
    function _exitVault(address vault, uint256 num, uint256 den) private {
        PrecompileLib.UserVaultEquity memory equity = PrecompileLib.userVaultEquity(address(this), vault);
        // Locked equity (e.g. HLP for 4 days after a deposit) stays; it is paid from free margin instead.
        if (equity.equity == 0 || uint64(block.timestamp) * 1000 <= equity.lockedUntilTimestamp) return;
        uint256 part = Math.min(Math.mulDiv(equity.equity, num, den), equity.equity);
        if (part == 0) return;
        CoreWriterLib.vaultTransfer(vault, false, uint64(part));
    }
}
