// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

import {CoreWriterLib} from "@hyper-evm-lib/src/CoreWriterLib.sol";
import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";

import {IOpenVault} from "../interfaces/IOpenVault.sol";
import {TrackedSpot} from "../types/VaultTypes.sol";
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

    /// @notice Reverts while a perp of `markets` the vault holds a position in trades its mark further than `bandBps`
    ///         from its oracle: the share price values positions at the mark (knowledge P1), so a pushed mark would
    ///         let a deposit or a withdrawal take value from the other holders.
    function requireMarksNearOracle(uint32[] storage markets, uint256 bandBps) external view {
        for (uint256 i = 0; i < markets.length; i++) {
            if (_isSpot(markets[i])) continue;
            uint32 perp = CoreValuation.perpIndex(markets[i]);
            if (PrecompileLib.position(address(this), perp).szi != 0) _markNearOracle(perp, bandBps);
        }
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
        (notional,,) = _closePerp(asset, num, den, bandBps, atLeastMinimum, atMark);
    }

    /// @notice `closePerp` for every perp in `markets` (spot pairs are skipped: `closeRest` sells tracked spot).
    /// @return notional Notional sent (6 decimals).
    /// @return expected Realised USD the closes add if they fill at the mark of this block (6 decimals).
    /// @return positions Hash of every listed perp position as the closes, if filled in full, leave it.
    function closeAll(uint32[] storage markets, uint256 num, uint256 den, uint256 bandBps, bool atLeastMinimum)
        external
        returns (uint256 notional, int256 expected, bytes32 positions)
    {
        for (uint256 i = 0; i < markets.length; i++) {
            if (_isSpot(markets[i])) continue;
            (uint256 sent, int256 gain, int64 left) = _closePerp(markets[i], num, den, bandBps, atLeastMinimum, false);
            notional += sent;
            expected += gain;
            positions = keccak256(abi.encode(positions, left));
        }
    }

    /// @notice Hash of every listed perp position now, comparable with `closeAll`'s.
    function positionsHash(uint32[] storage markets) external view returns (bytes32 positions) {
        for (uint256 i = 0; i < markets.length; i++) {
            if (_isSpot(markets[i])) continue;
            int64 szi = PrecompileLib.position(address(this), CoreValuation.perpIndex(markets[i])).szi;
            positions = keccak256(abi.encode(positions, szi));
        }
    }

    function _isSpot(uint32 asset) private pure returns (bool) {
        return asset >= 10_000 && asset < 100_000;
    }

    /// @return notional Notional sent.
    /// @return expected Realised USD it adds at the mark: + for a sale, - for a buy.
    /// @return left Position size once it fills.
    function _closePerp(uint32 asset, uint256 num, uint256 den, uint256 bandBps, bool atLeastMinimum, bool atMark)
        private
        returns (uint256 notional, int256 expected, int64 left)
    {
        uint32 perp = CoreValuation.perpIndex(asset);
        left = PrecompileLib.position(address(this), perp).szi;
        if (left == 0) return (0, 0, 0);
        uint8 szDecimals = PrecompileLib.perpAssetInfo(perp).szDecimals;
        // A short (left < 0) is closed by buying.
        uint256 ref = atMark ? PrecompileLib.normalizedMarkPx(perp) * 100 : _closeReference(asset, perp, left < 0);
        uint256 part;
        (part, notional) =
            _slice(uint256(uint64(left < 0 ? -left : left)), num, den, ref, 10 ** szDecimals * 100, atLeastMinimum);
        if (part == 0) return (0, 0, left);
        _sendClose(
            asset, left < 0, left < 0 ? ref * (BPS + bandBps) / BPS : ref * (BPS - bandBps) / BPS, part, szDecimals
        );
        // The NAV valued the position at the mark (knowledge M2): selling at it adds part × mark to realised USD.
        int256 value = int256(Math.mulDiv(part, PrecompileLib.normalizedMarkPx(perp), 10 ** szDecimals));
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

    /// @dev A long is closed by selling, no lower than the higher of oracle and mark minus the band; a short by
    ///      buying, no higher than the lower of the two plus the band (1e8 × human price).
    function _closeReference(uint32 asset, uint32 perp, bool isBuy) private view returns (uint256) {
        uint256 oraclePx = CoreValuation.oracleE8(asset);
        // normalizedMarkPx has 6 decimals.
        uint256 markPx = PrecompileLib.normalizedMarkPx(perp) * 100;
        return isBuy ? Math.min(oraclePx, markPx) : Math.max(oraclePx, markPx);
    }

    /// @notice Sells `num / den` of every tracked spot balance (at no less than `bandBps` below its price) and
    ///         withdraws the same fraction of unlocked HyperCore vault equity. Returns the spot notional sent.
    function closeRest(TrackedSpot[] storage spots, address[] storage vaults, uint256 num, uint256 den, uint256 bandBps)
        external
        returns (uint256 notional)
    {
        for (uint256 i = 0; i < spots.length; i++) {
            notional += _sellSpot(spots[i], num, den, bandBps, 0);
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

    /// @notice After a stop: sells `num / den` of an untracked spot token on its book (IOC, `bandBps` under the highest
    ///         spot price seen for it, `peakPx`, which this raises to the price now). The NAV values such a token at
    ///         zero, so whatever it fetches is a gain for the depositors; the ratchet keeps a book pushed down for a
    ///         moment from buying it cheap.
    function sellUntrackedSpot(
        mapping(uint64 => uint256) storage peakPx,
        uint64 token,
        uint64 spotIndex,
        uint256 num,
        uint256 den,
        uint256 bandBps
    ) external returns (uint256 notional) {
        uint256 px = PrecompileLib.normalizedSpotPx(spotIndex);
        if (px > peakPx[token]) peakPx[token] = px;
        return _sellSpot(TrackedSpot(token, spotIndex, 0), num, den, bandBps, peakPx[token]);
    }

    /// @param floorPx Price (1e8 × USD) the limit is banded under when above the token's price now.
    function _sellSpot(TrackedSpot memory spot, uint256 num, uint256 den, uint256 bandBps, uint256 floorPx)
        private
        returns (uint256)
    {
        uint64 balance = PrecompileLib.spotBalance(address(this), spot.token).total;
        if (balance == 0) return 0;
        PrecompileLib.TokenInfo memory info = PrecompileLib.tokenInfo(spot.token);
        uint256 lot = 10 ** (info.weiDecimals - info.szDecimals);
        uint256 part = Math.min(Math.mulDiv(balance, num, den), balance) / lot * lot;
        if (part == 0) return 0;

        uint256 px = Math.max(CoreValuation.spotPriceE8(spot), floorPx);
        uint256 notional = Math.mulDiv(part, px, 10 ** (info.weiDecimals + 2));
        if (notional < MIN_ORDER_NOTIONAL) return 0;

        uint256 limit = px * (BPS - bandBps) / BPS;
        CoreWriterLib.placeLimitOrder(
            uint32(10_000 + spot.spotIndex),
            false,
            roundPrice(limit, SPOT_MAX_DECIMALS - info.szDecimals, false),
            uint64(part * 1e8 / 10 ** info.weiDecimals),
            false,
            HLConstants.LIMIT_ORDER_TIF_IOC,
            0
        );
        return notional;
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
