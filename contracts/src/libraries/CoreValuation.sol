// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";

import {IClosingBands, IOpenVault, ISpotAllowlist} from "../interfaces/IOpenVault.sol";
import {HIP3_ASSET_OFFSET, HIP3_DEX_ASSETS, MIN_ORDER_USD, SPOT_ASSET_OFFSET, USDC_TOKEN} from "../types/Constants.sol";
import {Reading, TrackedSpot} from "../types/VaultTypes.sol";
import {VaultMath} from "./VaultMath.sol";

/// @title CoreValuation
/// @notice Reads the vault's HyperCore account through precompiles and values it in USDC (6 decimals).
/// @dev External library: runs via DELEGATECALL, so `address(this)` is the vault. Every precompile failure reverts —
///      an unreadable balance is never counted as zero.
library CoreValuation {
    /// @dev Gas for a precompile read that may fail: its cost is 2000 + 65 per byte of input and output.
    uint256 internal constant PRECOMPILE_GAS = 30_000;

    /// @notice Strict mode: lists each of `assets` (one already listed is skipped) against `factory`'s allowlist:
    ///         validator perps HyperCore knows, the spot pairs the factory allows (kept with the oracle of the same
    ///         coin's perp, which bands their orders and values the token) and the perps of allowed HIP-3 dexes. Any
    ///         other spot pair or dex reverts `MarketNotAllowed`. Listing adds nothing to the NAV: a market counts from
    ///         the first order that may open it.
    function listMarkets(
        mapping(uint32 => bool) storage isMarket,
        uint32[] storage markets,
        mapping(uint32 => bool) storage listedDex,
        mapping(uint32 => TrackedSpot) storage listedSpot,
        address factory,
        uint32[] calldata assets
    ) external {
        for (uint256 i = 0; i < assets.length; i++) {
            uint32 asset = assets[i];
            if (isMarket[asset]) continue;
            if (asset >= HIP3_ASSET_OFFSET) {
                uint32 dex = (asset - HIP3_ASSET_OFFSET) / HIP3_DEX_ASSETS;
                if (!ISpotAllowlist(factory).hip3Dex(dex)) revert IOpenVault.MarketNotAllowed(asset);
                listedDex[dex] = true;
            } else if (asset >= SPOT_ASSET_OFFSET) {
                uint64 spotIndex = asset - SPOT_ASSET_OFFSET;
                uint32 oracle = ISpotAllowlist(factory).spotOracle(spotIndex);
                if (oracle == 0) revert IOpenVault.MarketNotAllowed(asset);
                listedSpot[asset] = spotOf(spotIndex, oracle);
            } else {
                // A perp id HyperCore does not know would make every position read, and so every close, revert.
                PrecompileLib.perpAssetInfo(asset);
            }
            isMarket[asset] = true;
            markets.push(asset);
            emit IOpenVault.MarketAdded(asset);
        }
    }

    /// @notice Appends `spot` to the tracked list unless it is USDC or already tracked; `TooMany` past `max`.
    function trackSpot(
        TrackedSpot[] storage spots,
        mapping(uint64 => bool) storage isTracked,
        TrackedSpot memory spot,
        uint256 max
    ) external {
        if (isTracked[spot.token] || spot.token == USDC_TOKEN) return;
        if (spots.length >= max) revert IOpenVault.TooMany();
        isTracked[spot.token] = true;
        spots.push(spot);
        emit IOpenVault.SpotTracked(spot.token, spot.spotIndex);
    }

    /// @notice Takes `token` off the tracked list if its balance is zero or, with `maxLeft` above zero, worth less than
    ///         `maxLeft` (USDC, 6 decimals) at its oracle and none of it is on hold (a resting sell); a balance whose
    ///         oracle cannot be read is never taken off. Reverts `CannotPrune` otherwise.
    function untrackSpot(
        TrackedSpot[] storage spots,
        mapping(uint64 => bool) storage isTracked,
        uint64 token,
        uint256 maxLeft
    ) external {
        uint256 n = spots.length;
        uint256 i;
        while (i < n && spots[i].token != token) i++;
        if (i == n) revert IOpenVault.CannotPrune();
        TrackedSpot memory spot = spots[i];
        PrecompileLib.SpotBalance memory bal = PrecompileLib.spotBalance(address(this), token);
        if (bal.total != 0) {
            // `hold` (part of `total`) is the token a resting sell locks: none may rest on a token that leaves.
            if (maxLeft == 0 || bal.hold != 0 || tryOracleE8(spot.oracle - 1) == 0 || spotValue(spot) >= maxLeft) {
                revert IOpenVault.CannotPrune();
            }
        }
        spots[i] = spots[n - 1];
        spots.pop();
        isTracked[token] = false;
        emit IOpenVault.SpotUntracked(token);
    }

    /// @notice Takes HIP-3 dex `dex` off the NAV's list if it is on it and holds no position and an account value of
    ///         at most zero or, with `maxLeft` above zero, less than `maxLeft` (USDC, 6 decimals); returns whether it
    ///         did. Never the main dex.
    function removeDex(uint32[] storage dexes, mapping(uint32 => bool) storage isDex, uint32 dex, uint256 maxLeft)
        external
        returns (bool)
    {
        if (dex == 0 || !isDex[dex]) return false;
        PrecompileLib.AccountMarginSummary memory s = PrecompileLib.accountMarginSummary(dex, address(this));
        if (s.ntlPos != 0 || (s.accountValue > 0 && s.accountValue >= int256(maxLeft))) return false;
        uint256 n = dexes.length;
        uint256 i;
        while (dexes[i] != dex) i++;
        dexes[i] = dexes[n - 1];
        dexes.pop();
        isDex[dex] = false;
        emit IOpenVault.PerpDexRemoved(dex);
        return true;
    }

    /// @notice Takes HyperCore vault `vault` off the NAV's list if the vault's equity in it is zero. Reverts
    ///         `CannotPrune` otherwise.
    function removeVault(address[] storage vaults, mapping(address => bool) storage isVault, address vault) external {
        if (!isVault[vault] || PrecompileLib.userVaultEquity(address(this), vault).equity != 0) {
            revert IOpenVault.CannotPrune();
        }
        uint256 n = vaults.length;
        uint256 i;
        while (vaults[i] != vault) i++;
        vaults[i] = vaults[n - 1];
        vaults.pop();
        isVault[vault] = false;
        emit IOpenVault.CoreVaultUntracked(vault);
    }

    /// @notice Takes perp `asset` off `perps` if the vault holds no position in it. Reverts `CannotPrune` otherwise.
    function removePerp(uint32[] storage perps, uint32 asset) external {
        if (PrecompileLib.position(address(this), perpIndex(asset)).szi != 0) revert IOpenVault.CannotPrune();
        uint256 n = perps.length;
        uint256 i;
        while (perps[i] != asset) i++;
        perps[i] = perps[n - 1];
        perps.pop();
    }

    /// @notice Value of the HyperCore account: spot USDC + perp account value of every listed dex + tracked spot
    ///         tokens at their perp's oracle (no haircut: the oracle is what a push on the spot book cannot move) +
    ///         equity in HyperCore vaults such as HLP.
    function coreValue(uint32[] storage dexes, TrackedSpot[] storage spots, address[] storage vaults)
        external
        view
        returns (int256 value)
    {
        (value,,,) = _valueAndClosable(dexes, spots, vaults, false);
    }

    /// @notice One walk for one call: `coreValue` and, from the same reads, every other number the asset function
    ///         needs (`Reading`; ARCHITECTURE.md, "One model"): the perp notional of every dex, each tracked token's
    ///         value and its `unsellable` part, and over `active` (Strict mode) the gap between the mark (knowledge
    ///         M2) and the side worse for someone entering (`gapUp`) or leaving (`gapDown`), with each position's
    ///         size and close price (`perps`).
    /// @dev Size (10^szDecimals units) times a perp price (10^(6 - szDecimals) decimals) is USD with 6 decimals.
    function read(
        uint32[] storage dexes,
        TrackedSpot[] storage spots,
        address[] storage vaults,
        uint32[] storage active
    ) external view returns (Reading memory r) {
        (r.core, r.perpNotional, r.spots, r.unsellable) = _valueAndClosable(dexes, spots, vaults, true);
        uint256 n = active.length;
        r.perps = new uint256[](n);
        for (uint256 i = 0; i < n; i++) {
            uint256 gapUp;
            uint256 gapDown;
            (gapUp, gapDown, r.perps[i]) = _skewOf(perpIndex(active[i]));
            r.gapUp += gapUp;
            r.gapDown += gapDown;
        }
    }

    function _valueAndClosable(
        uint32[] storage dexes,
        TrackedSpot[] storage spots,
        address[] storage vaults,
        bool listValues
    ) private view returns (int256 value, uint256 perps, uint256[] memory spotValues, uint256 stuck) {
        address self = address(this);
        // Core spot USDC has 8 decimals. USDC the API key borrowed shows in the balance; the debt comes off.
        value = int256(uint256(PrecompileLib.spotBalance(self, USDC_TOKEN).total) / 100)
            - int256(uint256(borrowed(self, USDC_TOKEN)) / 100);

        for (uint256 i = 0; i < dexes.length; i++) {
            PrecompileLib.AccountMarginSummary memory s = PrecompileLib.accountMarginSummary(dexes[i], self);
            value += s.accountValue;
            perps += s.ntlPos;
        }
        uint256 n = spots.length;
        if (listValues) spotValues = new uint256[](n);
        for (uint256 i = 0; i < n; i++) {
            (uint256 spot, uint256 rest) = _spotValues(spots[i]);
            value += int256(spot);
            stuck += rest;
            if (listValues) spotValues[i] = spot;
        }
        for (uint256 i = 0; i < vaults.length; i++) {
            value += int256(uint256(PrecompileLib.userVaultEquity(self, vaults[i]).equity));
        }
    }

    /// @notice Account value of the main perp dex, where USDC deposited through the CoreDepositWallet lands (knowledge
    ///         X2): USDC, 6 decimals, as of the block's start.
    function mainPerpValue() external view returns (int256) {
        return PrecompileLib.accountMarginSummary(HLConstants.DEFAULT_PERP_DEX, address(this)).accountValue;
    }

    /// @notice What `user` owes HyperCore lending in `token` (token wei; knowledge R2). A failing precompile (an
    ///         account that never used lending, knowledge P6) means no debt; the read gets PRECOMPILE_GAS, since a
    ///         failing precompile uses up all the gas it is given (knowledge P3).
    function borrowed(address user, uint64 token) internal view returns (uint64) {
        (bool ok, bytes memory result) = HLConstants.BORROW_LEND_USER_STATE_PRECOMPILE_ADDRESS
        .staticcall{gas: PRECOMPILE_GAS}(
            abi.encode(user, token)
        );
        if (!ok || result.length < 128) return 0;
        return abi.decode(result, (PrecompileLib.BorrowLendUserTokenState)).borrow.value;
    }

    /// @notice Value of a tracked spot token balance in USDC (6 decimals), at its perp's oracle price, as the NAV
    ///         counts it; zero while that oracle cannot be read (deposits wait meanwhile, see `spotOraclesOk`).
    function spotValue(TrackedSpot memory spot) public view returns (uint256 total) {
        (total,) = _spotValues(spot);
    }

    /// @dev `spotValue` of `spot` and its unsellable part (USDC, 6 decimals), from one balance read: all of it when
    ///      its whole lots are worth less than the exchange minimum, else the sub-lot rest. A withdrawal is priced
    ///      without that part (`Reading.unsellable`), a deposit with it. Both zero when the oracle cannot be read.
    function _spotValues(TrackedSpot memory spot) private view returns (uint256 total, uint256 stuck) {
        // Every tracked token has a perp oracle (factory-allowed pairs only); one without would not be priced.
        if (spot.oracle == 0) return (0, 0);
        uint256 balance = PrecompileLib.spotBalance(address(this), spot.token).total;
        if (balance == 0) return (0, 0);
        uint256 px = spotPriceE8(spot);
        // The price is 1e8 × USD per whole token; dividing by 1e2 more brings the value to USDC's 6 decimals.
        uint256 unit = 10 ** (spot.weiDecimals + 2);
        total = Math.mulDiv(balance, px, unit);
        uint256 lot = 10 ** (spot.weiDecimals - spot.szDecimals);
        uint256 lots = Math.mulDiv(balance / lot * lot, px, unit);
        stuck = lots >= MIN_ORDER_USD ? total - lots : total;
    }

    /// @notice Value at its oracle (USDC, 6 decimals) of the whole lots (10^(weiDecimals - szDecimals) wei) of a
    ///         tracked spot balance: what a sale of all of it orders. Zero while the oracle cannot be read.
    function sellable(TrackedSpot memory spot) internal view returns (uint256) {
        if (spot.oracle == 0) return 0;
        uint256 lot = 10 ** (spot.weiDecimals - spot.szDecimals);
        uint256 lots = PrecompileLib.spotBalance(address(this), spot.token).total / lot * lot;
        if (lots == 0) return 0;
        return Math.mulDiv(lots, spotPriceE8(spot), 10 ** (spot.weiDecimals + 2));
    }

    /// @notice Spot market `spotIndex` (quoted in USDC, or it reverts) as a tracked entry priced by perp `oracle - 1`,
    ///         with its token's decimals.
    function spotOf(uint64 spotIndex, uint32 oracle) public view returns (TrackedSpot memory) {
        uint64 token = spotToken(spotIndex);
        PrecompileLib.TokenInfo memory info = PrecompileLib.tokenInfo(token);
        return TrackedSpot(token, spotIndex, oracle, info.szDecimals, info.weiDecimals);
    }

    /// @notice Price of a spot token (1e8 × USD per whole token): the oracle of the same coin's perp when it has one
    ///         (tracked tokens always do; knowledge M1, M3), 0 while it cannot be read; otherwise the spot price, used
    ///         only to sell untracked tokens after a stop.
    function spotPriceE8(TrackedSpot memory spot) internal view returns (uint256) {
        return spot.oracle != 0 ? tryOracleE8(spot.oracle - 1) : PrecompileLib.normalizedSpotPx(spot.spotIndex);
    }

    /// @notice Whether every tracked spot token's oracle can be read.
    function spotOraclesOk(TrackedSpot[] storage spots) external view returns (bool) {
        uint256 n = spots.length;
        for (uint256 i = 0; i < n; i++) {
            if (_tryOracleRaw(perpIndex(spots[i].oracle - 1)) == 0) return false;
        }
        return true;
    }

    /// @notice `oracleE8`, or 0 if the oracle precompile fails (read with PRECOMPILE_GAS, knowledge P3), so a broken
    ///         oracle values its token at zero instead of blocking every NAV read.
    function tryOracleE8(uint32 asset) internal view returns (uint256) {
        uint32 perp = perpIndex(asset);
        uint256 raw = _tryOracleRaw(perp);
        return raw == 0 ? 0 : raw * 10 ** (2 + PrecompileLib.perpAssetInfo(perp).szDecimals);
    }

    /// @dev Perp `perp`'s oracle price as the precompile gives it (6 - szDecimals decimals), or 0 if it fails.
    function _tryOracleRaw(uint32 perp) private view returns (uint256) {
        (bool ok, bytes memory result) =
            HLConstants.ORACLE_PX_PRECOMPILE_ADDRESS.staticcall{gas: PRECOMPILE_GAS}(abi.encode(perp));
        if (!ok || result.length < 32) return 0;
        return abi.decode(result, (uint64));
    }

    /// @dev One perp of `read`: what the worse side adds for a depositor (`up`), takes off for a leaver (`down`), and
    ///      the size and price a close is sized from, packed (0 when flat).
    function _skewOf(uint32 perp) private view returns (uint256 up, uint256 down, uint256 close) {
        int64 szi = PrecompileLib.position(address(this), perp).szi;
        if (szi == 0) return (0, 0, 0);
        uint256 markPx = PrecompileLib.markPx(perp);
        uint256 oraclePx = PrecompileLib.oraclePx(perp);
        uint256 size = uint64(szi < 0 ? -szi : szi);
        uint256 gap = (markPx > oraclePx ? markPx - oraclePx : oraclePx - markPx) * size;
        // A long under the oracle, or a short over it, is worth more at the oracle: a deposit pays that.
        if ((szi > 0) == (oraclePx > markPx)) up = gap;
        else down = gap;
        // A long closes by selling from the higher of the two prices, a short by buying from the lower.
        close = size << 128 | (szi < 0 ? Math.min(markPx, oraclePx) : Math.max(markPx, oraclePx));
    }

    /// @notice Reverts `QueueOwed` unless the free USDC on HyperCore (spot USDC not on hold plus withdrawable perp
    ///         margin) covers `missing`, what unpaid withdrawals still need beyond HyperEVM, plus the earlier orders'
    ///         margin still on its way, plus this opening order's margin.
    /// @param asset The order's market.
    /// @param perp Whether it is a perp (margin = notional over the leverage) or a token buy (margin = notional).
    /// @param notional The order's notional (USDC, 6 decimals).
    /// @param missing The USDC the queue needs beyond HyperEVM.
    /// @param sum The margin the credit window's earlier opening orders take together.
    /// @param base The free USDC the first of them read (0: none yet); what the free USDC has fallen by since has
    ///        landed, the rest of `sum` is still on its way (knowledge W5) and counts.
    /// @return margin This order's margin.
    /// @return free The free USDC read now.
    function requireQueueCovered(uint32 asset, bool perp, uint256 notional, uint256 missing, uint256 sum, uint256 base)
        external
        view
        returns (uint256 margin, uint256 free)
    {
        margin =
            perp ? notional / Math.max(PrecompileLib.position(address(this), perpIndex(asset)).leverage, 1) : notional;
        PrecompileLib.SpotBalance memory spot = PrecompileLib.spotBalance(address(this), USDC_TOKEN);
        free = (spot.total > spot.hold ? spot.total - spot.hold : 0) / 100 + PrecompileLib.withdrawable(address(this));
        uint256 landed = base > free ? base - free : 0;
        uint256 outstanding = sum > landed ? sum - landed : 0;
        if (free < missing + outstanding + margin) revert IOpenVault.QueueOwed(missing);
    }

    /// @notice Notional of the perp positions on every dex (USDC, 6 decimals).
    function perpNotional(uint32[] storage dexes) external view returns (uint256 value) {
        for (uint256 i = 0; i < dexes.length; i++) {
            value += PrecompileLib.accountMarginSummary(dexes[i], address(this)).ntlPos;
        }
    }

    /// @notice Whether nothing is left to close: the positions of each dex, the `sellable` part of each tracked spot
    ///         balance (only `withSpots`) and each HyperCore vault equity all below `dust` (USDC, 6 decimals; knowledge
    ///         X9).
    function onlyDust(
        uint32[] storage dexes,
        TrackedSpot[] storage spots,
        address[] storage vaults,
        uint256 dust,
        bool withSpots
    ) external view returns (bool) {
        for (uint256 i = 0; i < dexes.length; i++) {
            if (PrecompileLib.accountMarginSummary(dexes[i], address(this)).ntlPos >= dust) return false;
        }
        for (uint256 i = 0; withSpots && i < spots.length; i++) {
            if (sellable(spots[i]) >= dust) return false;
        }
        for (uint256 i = 0; i < vaults.length; i++) {
            if (PrecompileLib.userVaultEquity(address(this), vaults[i]).equity >= dust) return false;
        }
        return true;
    }

    /// @notice Base token of spot market `spotIndex`. Reverts unless the market exists and is quoted in USDC.
    function spotToken(uint64 spotIndex) public view returns (uint64 token) {
        PrecompileLib.SpotInfo memory info = PrecompileLib.spotInfo(spotIndex);
        if (info.tokens[1] != USDC_TOKEN) revert IOpenVault.SpotMismatch(info.tokens[0], spotIndex);
        return info.tokens[0];
    }

    /// @dev Oracle price has (6 - szDecimals) decimals; × 10^(2 + szDecimals) gives 1e8 × human price.
    function oracleE8(uint32 asset) internal view returns (uint256) {
        uint32 perp = perpIndex(asset);
        uint8 szDecimals = PrecompileLib.perpAssetInfo(perp).szDecimals;
        return uint256(PrecompileLib.oraclePx(perp)) * 10 ** (2 + szDecimals);
    }

    /// @notice Precompile index of a perp asset. Orders use asset ids, which for HIP-3 perps are
    ///         100000 + dex × 10000 + index; precompiles take the same number without the 100000.
    function perpIndex(uint32 asset) internal pure returns (uint32) {
        return asset >= HIP3_ASSET_OFFSET ? asset - HIP3_ASSET_OFFSET : asset;
    }
}
