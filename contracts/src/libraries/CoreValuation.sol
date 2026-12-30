// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";

import {IOpenVault} from "../interfaces/IOpenVault.sol";
import {HIP3_ASSET_OFFSET, MIN_ORDER_USD, USDC_TOKEN} from "../types/Constants.sol";
import {CloseCost, TrackedSpot} from "../types/VaultTypes.sol";

/// @title CoreValuation
/// @notice Reads the vault's HyperCore account through precompiles and values it in USDC (6 decimals).
/// @dev External library: runs via DELEGATECALL, so `address(this)` is the vault. Every precompile failure reverts —
///      an unreadable balance is never counted as zero.
library CoreValuation {
    /// @dev Gas for a precompile read that may fail: its cost is 2000 + 65 per byte of input and output.
    uint256 internal constant PRECOMPILE_GAS = 30_000;

    /// @notice Appends `spot` to the tracked list unless it is USDC or already tracked.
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

    /// @notice `coreValue` and what a withdrawal's closes would sell, from one walk (a withdrawal needs both): the
    ///         notional of every perp position on the vault's dexes (whole, not scaled), the value of each tracked
    ///         spot balance at its oracle, in `spots` order (the caller takes its slices), and `unsellable`, the part
    ///         of those balances no sale can take (see `unsellable`), which a leaver is not paid for. USDC, 6 decimals.
    function valueAndClosable(uint32[] storage dexes, TrackedSpot[] storage spots, address[] storage vaults)
        external
        view
        returns (int256 value, uint256 perps, uint256[] memory spotValues, uint256 stuck)
    {
        return _valueAndClosable(dexes, spots, vaults, true);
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

    /// @notice Records the baseline of a closing-cost measurement in `hold`: the account's USD that only trading
    ///         changes, not prices, in its two places (`cashParts`).
    function recordBase(CloseCost storage hold, uint32[] storage dexes, address[] storage vaults) external {
        (int256 perp, uint256 spot) = cashParts(dexes, vaults);
        (hold.rawBase, hold.spotBase) = (int128(perp), uint128(spot));
    }

    /// @notice What the closing round of `hold` cost, measured once every position and token balance is where its
    ///         orders leave them: in each place its orders add to, what they add at their send blocks' prices
    ///         (`expected`: perp closes at the mark to the perp dexes' realised USD, token sales at the oracle to spot
    ///         USDC, `sold`) less what that place grew by since the baseline. A place none of its orders adds to is
    ///         not read, so USDC someone sends there changes nothing. A place that grew by more than its orders add
    ///         at those prices is unexplained (USDC sent to the account; HyperCore shows no fills, so a gift and a
    ///         better fill look the same) and returns -1: the round keeps the fixed estimate. USDC sent to a place
    ///         the round adds to, less than what its orders there cost, cannot be told from a better fill and lowers
    ///         the cost by its amount (see SECURITY_REVIEW, random-action campaign).
    /// @return spent The cost (6 decimals), or -1.
    function roundCost(CloseCost storage hold, uint32[] storage dexes, address[] storage vaults)
        external
        view
        returns (int256 spent)
    {
        (int256 perp, uint256 spot) = cashParts(dexes, vaults);
        int256 sold = int256(uint256(hold.sold));
        if (hold.perpSent) {
            spent = hold.expected - sold - (perp - hold.rawBase);
            if (spent < 0) return -1;
        }
        if (sold != 0) {
            int256 sales = sold - (int256(spot) - int256(uint256(hold.spotBase)));
            if (sales < 0) return -1;
            spent += sales;
        }
    }

    /// @notice The account's USD that only trading changes, not prices (6 decimals), where the closes add it: `perp`,
    ///         the realised USD of every perp dex (account value without the positions' value at the mark, knowledge
    ///         P1) and the equity in HyperCore vaults (an exit moves it to the perp dex), and `spot`, spot USDC. A perp
    ///         close adds its realised USD to the first, a token sale its USDC to the second. Nothing else of the
    ///         vault's moves USDC between them while a closing cost is measured (no funds request, deposit or leader
    ///         USD move; see OpenVaultQueue._settleCost).
    function cashParts(uint32[] storage dexes, address[] storage vaults)
        internal
        view
        returns (int256 perp, uint256 spot)
    {
        address self = address(this);
        spot = uint256(PrecompileLib.spotBalance(self, USDC_TOKEN).total) / 100;
        for (uint256 i = 0; i < dexes.length; i++) {
            perp += PrecompileLib.accountMarginSummary(dexes[i], self).rawUsd;
        }
        for (uint256 i = 0; i < vaults.length; i++) {
            perp += int256(uint256(PrecompileLib.userVaultEquity(self, vaults[i]).equity));
        }
    }

    /// @notice What `user` owes HyperCore lending in `token` (token wei; knowledge R2). The precompile fails for an
    ///         account that never used lending (knowledge P6), which means no debt; a failing precompile call uses up
    ///         all the gas it is given (knowledge P3), so it gets a fixed allowance, not the rest of the transaction.
    function borrowed(address user, uint64 token) internal view returns (uint64) {
        (bool ok, bytes memory result) = HLConstants.BORROW_LEND_USER_STATE_PRECOMPILE_ADDRESS
        .staticcall{gas: PRECOMPILE_GAS}(
            abi.encode(user, token)
        );
        if (!ok || result.length < 128) return 0;
        return abi.decode(result, (PrecompileLib.BorrowLendUserTokenState)).borrow.value;
    }

    /// @notice Value of a tracked spot token balance in USDC (6 decimals), at its perp's oracle price; zero while that
    ///         oracle cannot be read (deposits wait meanwhile, see `spotOraclesOk`).
    function spotValue(TrackedSpot memory spot) public view returns (uint256) {
        // Every tracked token has a perp oracle (factory-allowed pairs only); one without would not be priced.
        if (spot.oracle == 0) return 0;
        uint64 balance = PrecompileLib.spotBalance(address(this), spot.token).total;
        if (balance == 0) return 0;
        // The price is 1e8 × USD per whole token; dividing by 1e2 more brings the value to USDC's 6 decimals.
        return Math.mulDiv(balance, spotPriceE8(spot), 10 ** (spot.weiDecimals + 2));
    }

    /// @notice The value at their oracles of what no sale can take of the tracked spot balances (USDC, 6 decimals): a
    ///         balance whose whole lots are worth less than the exchange minimum in full (`CoreOrders._sellSpot` sends
    ///         no order for it), and the sub-lot rest of any other. A withdrawal is priced without it (a leaver can
    ///         be paid only out of what the vault can sell; it stays with the holders who remain, anyone's gift
    ///         included), a deposit with it. Zero for a token whose oracle cannot be read, as `spotValue`.
    function unsellable(TrackedSpot[] storage spots) internal view returns (uint256 sum) {
        uint256 n = spots.length;
        for (uint256 i = 0; i < n; i++) {
            (, uint256 rest) = _spotValues(spots[i]);
            sum += rest;
        }
    }

    /// @notice The two sides of `OpenVault.quotePrices`: `markSkew`'s `up` and `down` over `perps`, with what is
    ///         `unsellable` of `spots` in `down`.
    function quoteSkew(uint32[] storage perps, TrackedSpot[] storage spots)
        external
        view
        returns (uint256 up, uint256 down)
    {
        uint256 n = perps.length;
        for (uint256 i = 0; i < n; i++) {
            (uint256 gapUp, uint256 gapDown,) = _skewOf(perpIndex(perps[i]));
            up += gapUp;
            down += gapDown;
        }
        down += unsellable(spots);
    }

    /// @dev `spotValue` of `spot` and the part of it that is `unsellable`, from one balance read.
    function _spotValues(TrackedSpot memory spot) private view returns (uint256 total, uint256 stuck) {
        if (spot.oracle == 0) return (0, 0);
        uint256 balance = PrecompileLib.spotBalance(address(this), spot.token).total;
        if (balance == 0) return (0, 0);
        uint256 px = spotPriceE8(spot);
        uint256 unit = 10 ** (spot.weiDecimals + 2);
        total = Math.mulDiv(balance, px, unit);
        uint256 lot = 10 ** (spot.weiDecimals - spot.szDecimals);
        uint256 lots = Math.mulDiv(balance / lot * lot, px, unit);
        stuck = lots >= MIN_ORDER_USD ? total - lots : total;
    }

    /// @notice Value at its oracle of the whole lots (10^(weiDecimals - szDecimals) wei) of a tracked spot balance: what
    ///         a sale of all of it orders (`CoreOrders._sellSpot` sells whole lots and skips a sale under the exchange
    ///         minimum). Zero while the oracle cannot be read, as `spotValue`.
    function sellable(TrackedSpot memory spot) internal view returns (uint256) {
        if (spot.oracle == 0) return 0;
        uint256 lot = 10 ** (spot.weiDecimals - spot.szDecimals);
        uint256 lots = PrecompileLib.spotBalance(address(this), spot.token).total / lot * lot;
        if (lots == 0) return 0;
        return Math.mulDiv(lots, spotPriceE8(spot), 10 ** (spot.weiDecimals + 2));
    }

    /// @notice Spot market `spotIndex` (quoted in USDC, or it reverts) as a tracked entry priced by perp `oracle - 1`,
    ///         with its token's decimals.
    function spotOf(uint64 spotIndex, uint32 oracle) external view returns (TrackedSpot memory) {
        uint64 token = spotToken(spotIndex);
        PrecompileLib.TokenInfo memory info = PrecompileLib.tokenInfo(token);
        return TrackedSpot(token, spotIndex, oracle, info.szDecimals, info.weiDecimals);
    }

    /// @notice Price of a spot token (1e8 × USD per whole token): the oracle of the same coin's perp when it has one
    ///         (tracked tokens always do), which a push on the spot book cannot move (knowledge M1, M3), or 0 while
    ///         it cannot be read; otherwise the spot price, used only to sell untracked tokens after a stop.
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

    /// @notice `oracleE8`, or 0 if the oracle precompile fails. A failing precompile uses up all the gas it is given
    ///         (knowledge P3), so it gets a fixed allowance: a broken oracle values its token at zero instead of
    ///         freezing every NAV read, and with it every withdrawal and the stop.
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

    /// @notice How far the account value (which values every perp position at its mark, knowledge M2) is from the
    ///         side that is worse for someone entering or leaving, over the perps of `perps` the vault holds: `up` is
    ///         what valuing longs at max(mark, oracle) and shorts at min(mark, oracle) adds (a deposit's price), `down`
    ///         what valuing longs at min and shorts at max takes off (a withdrawal's price), both USDC with 6 decimals
    ///         and never negative. A mark pushed away from the oracle then moves neither price in favour of the person
    ///         trading shares.
    ///         From the same reads, for a withdrawal: `closes`, for each position in `perps` order its size (high 128
    ///         bits, size units) and the raw price its close is banded from (low 128 bits), so the caller sizes its
    ///         slices as `CoreOrders.closeRound` does (whole size units) once it knows how many shares it burns.
    /// @dev Size (10^szDecimals units) times a perp price (10^(6 - szDecimals) decimals) is USD with 6 decimals, so the
    ///      raw values multiply without scaling.
    function markSkew(uint32[] storage perps)
        external
        view
        returns (uint256 up, uint256 down, uint256[] memory closes)
    {
        uint256 n = perps.length;
        closes = new uint256[](n);
        for (uint256 i = 0; i < n; i++) {
            uint256 gapUp;
            uint256 gapDown;
            (gapUp, gapDown, closes[i]) = _skewOf(perpIndex(perps[i]));
            up += gapUp;
            down += gapDown;
        }
    }

    /// @dev One perp of `markSkew`: what the worse side adds for a depositor, takes off for a leaver, and the size and
    ///      price a close is sized from, packed (0 when flat).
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

    /// @notice Notional of the perp positions on every dex (USDC, 6 decimals).
    function perpNotional(uint32[] storage dexes) external view returns (uint256 value) {
        for (uint256 i = 0; i < dexes.length; i++) {
            value += PrecompileLib.accountMarginSummary(dexes[i], address(this)).ntlPos;
        }
    }

    /// @notice Whether nothing is left to close: the positions of each dex, the part of each tracked spot balance a
    ///         sale can order (`sellable`) and each HyperCore vault equity below `dust` (USDC), which HyperCore would
    ///         not take as an order (knowledge X9). A token balance worth more whose whole lots are worth less can
    ///         never be sold, so it does not hold up the distribution.
    function onlyDust(uint32[] storage dexes, TrackedSpot[] storage spots, address[] storage vaults, uint256 dust)
        external
        view
        returns (bool)
    {
        for (uint256 i = 0; i < dexes.length; i++) {
            if (PrecompileLib.accountMarginSummary(dexes[i], address(this)).ntlPos >= dust) return false;
        }
        for (uint256 i = 0; i < spots.length; i++) {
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
