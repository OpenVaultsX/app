// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

import {CoreWriterLib} from "@hyper-evm-lib/src/CoreWriterLib.sol";
import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";

import {IOpenVault} from "../interfaces/IOpenVault.sol";
import {CloseArgs, CloseResult, TrackedSpot} from "../types/VaultTypes.sol";
import {CoreValuation} from "./CoreValuation.sol";

/// @title CoreOrders
/// @notice Orders the vault sends to HyperCore by itself: closing a fraction of positions (for withdrawals and the
///         emergency stop) and the price band checks of strict-mode orders. CoreWriter prices and sizes are
///         1e8 × the human value.
/// @dev External library: runs via DELEGATECALL, so CoreWriter actions are sent from the vault's address.
library CoreOrders {
    /// @dev Basis points: 10,000 = 100%.
    uint256 internal constant BPS = 10_000;
    /// @dev HyperCore rejects orders below 10 USD notional, except a reduce-only order closing a whole position.
    uint256 internal constant MIN_ORDER_NOTIONAL = 10e6;
    /// @dev Perp prices have at most 6 - szDecimals decimals (Hyperliquid tick rules).
    uint8 internal constant PERP_MAX_DECIMALS = 6;
    /// @dev Spot prices have at most 8 - szDecimals decimals (Hyperliquid tick rules).
    uint8 internal constant SPOT_MAX_DECIMALS = 8;

    /// @notice Strict-mode order check: the limit within `bandBps` of `oracleAsset`'s oracle and, unless the order
    ///         only reduces (`notional` 0), the notional at most `maxNotionalBps` of the NAV.
    function checkOrder(
        uint32 oracleAsset,
        uint64 limitPx,
        uint256 notional,
        uint256 bandBps,
        int256 nav,
        uint256 maxNotionalBps
    ) external view {
        if (oracleAsset >= 100_000) requireInHip3Band(oracleAsset, limitPx, bandBps);
        else requireInBand(oracleAsset, limitPx, bandBps);
        uint256 maxNotional = nav > 0 ? uint256(nav) * maxNotionalBps / BPS : 0;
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
    /// @param atLeastMinimum Close at least the exchange minimum (or the whole position if smaller) instead of
    ///        skipping a slice below it, so a shortfall of a few dollars cannot get stuck.
    /// @param atMark Price off the mark alone: a stopped vault whose closes the oracle kept from filling for long.
    function closePerp(uint32 asset, uint256 num, uint256 den, uint256 bandBps, bool atLeastMinimum, bool atMark)
        external
        returns (uint256 notional)
    {
        (notional,,) = _closePerp(asset, CloseArgs(num, den, bandBps, atLeastMinimum, atMark, 1), true);
    }

    /// @notice One call of a closing round (Strict mode): closes `c.num / c.den` of each perp in `perps` and sells the
    ///         same fraction of each spot token in `spots` that `sent` does not show as done in `round`, and marks
    ///         each it takes (perps by asset id, spot tokens by 10000 + spot index). At most `c.max` orders go out; a
    ///         market with nothing to send (flat, empty, or a slice under the exchange minimum) costs only its reads
    ///         and no place in the call, so flat markets cannot push a round into more calls. For each market it walks
    ///         it adds what its order adds at this block's prices (`expected`) and the hash of what the market holds
    ///         once the order fills (`positions`), so a round spread over calls is measured as one.
    function closeRound(
        uint32[] storage perps,
        TrackedSpot[] storage spots,
        mapping(uint32 => uint32) storage sent,
        uint32 round,
        CloseArgs memory c
    ) external returns (CloseResult memory r) {
        uint256 left = c.max;
        uint256 n = perps.length;
        for (uint256 i = 0; i < n; i++) {
            uint32 asset = perps[i];
            if (sent[asset] == round) continue;
            (uint256 part, int256 gain, int64 size) = _closePerp(asset, c, left > 0);
            if (part != 0) {
                // Something to send and no place left: the next call takes it.
                if (left == 0) return r;
                left--;
                r.sent = true;
            }
            sent[asset] = round;
            r.notional += part;
            r.expected += gain;
            r.positions = _addPosition(r.positions, asset, size);
        }
        n = spots.length;
        for (uint256 i = 0; i < n; i++) {
            TrackedSpot memory spot = spots[i];
            uint32 asset = uint32(10_000 + spot.spotIndex);
            if (sent[asset] == round) continue;
            (uint256 part, uint64 balance) = _sellSpot(spot, c.num, c.den, c.bandBps, 0, left > 0);
            if (part != 0) {
                if (left == 0) return r;
                left--;
                r.sent = true;
            }
            sent[asset] = round;
            r.notional += part;
            // A sale at the oracle adds its notional in USDC.
            r.expected += int256(part);
            r.positions = _addBalance(r.positions, asset, balance);
        }
        r.done = true;
    }

    /// @notice One step of the stop (Strict mode): closes all of each perp in `perps` and sells all of each spot token
    ///         in `spots` not closed within `delay` (by `closedAt`, perps by asset id, spot tokens by 10000 + spot
    ///         index), at most `c.max` orders (a market with nothing to send takes no place), with reduce-only IOCs
    ///         within `c.bandBps`.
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
        uint256 n = perps.length;
        for (uint256 i = 0; i < n; i++) {
            uint32 asset = perps[i];
            if (!_due(closedAt, asset, delay)) continue;
            (uint256 part,,) = _closePerp(asset, c, left > 0);
            if (part != 0) {
                if (left == 0) return (notional, stepped);
                left--;
            }
            closedAt[asset] = uint64(block.timestamp);
            stepped = true;
            notional += part;
        }
        n = spots.length;
        for (uint256 i = 0; i < n; i++) {
            TrackedSpot memory spot = spots[i];
            uint32 asset = uint32(10_000 + spot.spotIndex);
            if (!_due(closedAt, asset, delay)) continue;
            (uint256 part,) = _sellSpot(spot, c.num, c.den, c.bandBps, 0, left > 0);
            if (part != 0) {
                if (left == 0) return (notional, stepped);
                left--;
            }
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
        uint256 n = perps.length;
        for (uint256 i = 0; i < n; i++) {
            uint32 asset = perps[i];
            positions = _addPosition(
                positions, asset, PrecompileLib.position(address(this), CoreValuation.perpIndex(asset)).szi
            );
        }
        n = spots.length;
        for (uint256 i = 0; i < n; i++) {
            TrackedSpot memory spot = spots[i];
            positions = _addBalance(
                positions, uint32(10_000 + spot.spotIndex), PrecompileLib.spotBalance(address(this), spot.token).total
            );
        }
    }

    /// @dev Adds position `size` of `asset` to `positions`. A sum, so the order of the list does not matter, and a flat
    ///      position adds nothing, so neither does pruning one (`prune` takes only flat markets).
    function _addPosition(bytes32 positions, uint32 asset, int64 size) private pure returns (bytes32) {
        if (size == 0) return positions;
        unchecked {
            return bytes32(uint256(positions) + uint256(keccak256(abi.encode(asset, size))));
        }
    }

    /// @dev Adds token balance `balance` (wei) of spot market `asset` to `positions`, as `_addPosition`.
    function _addBalance(bytes32 positions, uint32 asset, uint64 balance) private pure returns (bytes32) {
        if (balance == 0) return positions;
        unchecked {
            return bytes32(uint256(positions) + uint256(keccak256(abi.encode(asset, balance))));
        }
    }

    /// @notice Withdraws `num / den` of the unlocked equity in each HyperCore vault of `vaults`.
    function exitVaults(address[] storage vaults, uint256 num, uint256 den) external {
        for (uint256 i = 0; i < vaults.length; i++) {
            _exitVault(vaults[i], num, den);
        }
    }

    /// @param send Send the order; otherwise only return the notional it would have (expected 0, position unchanged).
    /// @return notional Notional sent (or that would be sent).
    /// @return expected Realised USD it adds at the mark: + for a sale, - for a buy.
    /// @return left Position size once it fills.
    function _closePerp(uint32 asset, CloseArgs memory c, bool send)
        private
        returns (uint256 notional, int256 expected, int64 left)
    {
        uint32 perp = CoreValuation.perpIndex(asset);
        left = PrecompileLib.position(address(this), perp).szi;
        if (left == 0) return (0, 0, 0);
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
        (part, notional) = _slice(
            uint256(uint64(left < 0 ? -left : left)), c.num, c.den, ref, 10 ** szDecimals * 100, c.atLeastMinimum
        );
        if (part == 0 || !send) return (notional, 0, left);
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

    /// @notice Sells `num / den` of every tracked spot balance (at no less than `bandBps` below its price) and
    ///         withdraws the same fraction of unlocked HyperCore vault equity. Returns the spot notional sent.
    function closeRest(TrackedSpot[] storage spots, address[] storage vaults, uint256 num, uint256 den, uint256 bandBps)
        external
        returns (uint256 notional)
    {
        for (uint256 i = 0; i < spots.length; i++) {
            (uint256 part,) = _sellSpot(spots[i], num, den, bandBps, 0, true);
            notional += part;
        }
        for (uint256 i = 0; i < vaults.length; i++) {
            _exitVault(vaults[i], num, den);
        }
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
        if (notional >= MIN_ORDER_NOTIONAL) return (part, notional);
        if (!atLeastMinimum) return (0, 0);
        part = Math.min(Math.mulDiv(MIN_ORDER_NOTIONAL, unit, px, Math.Rounding.Ceil), size);
        notional = Math.mulDiv(part, px, unit);
    }

    /// @dev OpenVaultBase.EMERGENCY_STEP_DELAY and UNTRACKED_STEP_BPS, for `sellOffList`.
    uint256 internal constant STEP_DELAY = 1 minutes;
    uint256 internal constant UNTRACKED_STEP_BPS = 2500;

    /// @notice `OpenVault.sellUntrackedSpot`: sells UNTRACKED_STEP_BPS of spot token `token` (market `spotIndex`) on
    ///         its book, at most once per STEP_DELAY per token (`closedAt`, by 10000 + spot index): an untracked token
    ///         after a stop (`stoppedAt`, 0 while running), a tracked one whose perp oracle cannot be read, or any
    ///         tracked one a day after the stop. Reverts `NothingToClose` if nothing was offered; returns the notional.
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
        uint32 asset = uint32(10_000 + spotIndex);
        uint256 last = closedAt[asset];
        if (last != 0 && block.timestamp < last + STEP_DELAY) revert IOpenVault.NotReady(last + STEP_DELAY);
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
            TrackedSpot(token, spotIndex, 0, info.szDecimals, info.weiDecimals), num, den, bandBps, peakPx[token], true
        );
    }

    /// @param floorPx Price (1e8 × USD) the limit is banded under when above the token's price now.
    /// @param send Send the order; otherwise only return the notional it would have.
    /// @return notional Notional sent (or that would be sent), at the token's price.
    /// @return left The token balance (wei) once the sale fills in full (the balance now if nothing is sent).
    function _sellSpot(TrackedSpot memory spot, uint256 num, uint256 den, uint256 bandBps, uint256 floorPx, bool send)
        private
        returns (uint256 notional, uint64 left)
    {
        left = PrecompileLib.spotBalance(address(this), spot.token).total;
        if (left == 0) return (0, 0);
        uint256 lot = 10 ** (spot.weiDecimals - spot.szDecimals);
        uint256 part = Math.min(Math.mulDiv(left, num, den), left) / lot * lot;
        if (part == 0) return (0, left);

        uint256 px = Math.max(CoreValuation.spotPriceE8(spot), floorPx);
        notional = Math.mulDiv(part, px, 10 ** (spot.weiDecimals + 2));
        if (notional < MIN_ORDER_NOTIONAL) return (0, left);
        if (!send) return (notional, left);
        _sendSale(spot, px * (BPS - bandBps) / BPS, part);
        left -= uint64(part);
    }

    /// @dev Sends an IOC selling `part` (wei) of `spot`'s token at no less than `limit` (1e8 × price).
    function _sendSale(TrackedSpot memory spot, uint256 limit, uint256 part) private {
        CoreWriterLib.placeLimitOrder(
            uint32(10_000 + spot.spotIndex),
            false,
            roundPrice(limit, SPOT_MAX_DECIMALS - spot.szDecimals, false),
            uint64(part * 1e8 / 10 ** spot.weiDecimals),
            false,
            HLConstants.LIMIT_ORDER_TIF_IOC,
            0
        );
    }

    function _exitVault(address vault, uint256 num, uint256 den) private {
        PrecompileLib.UserVaultEquity memory equity = PrecompileLib.userVaultEquity(address(this), vault);
        // Locked equity (e.g. HLP for 4 days after a deposit) stays; it is paid from free margin instead.
        if (equity.equity == 0 || uint64(block.timestamp) * 1000 <= equity.lockedUntilTimestamp) return;
        uint256 part = Math.min(Math.mulDiv(equity.equity, num, den), equity.equity);
        if (part == 0) return;
        CoreWriterLib.vaultTransfer(vault, false, uint64(part));
    }
}
