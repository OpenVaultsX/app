// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";

import {IClosingBands, IOpenVault} from "../interfaces/IOpenVault.sol";
import {HIP3_ASSET_OFFSET, MIN_ORDER_USD, SPOT_ASSET_OFFSET, USDC_TOKEN} from "../types/Constants.sol";
import {Reading, TrackedSpot} from "../types/VaultTypes.sol";
import {VaultMath} from "./VaultMath.sol";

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

    /// @notice One walk for one call: `coreValue` and, from the same reads, every other number the one asset function
    ///         needs (`Reading`): the perp notional of every dex, each tracked token's value and the part of it no
    ///         sale can take (`unsellable`), and over `active` (Strict mode) how far the account value, which values
    ///         every perp position at its mark (knowledge M2), is from the side worse for someone entering (`gapUp`:
    ///         longs at max(mark, oracle), shorts at min) or leaving (`gapDown`: the other way round), with each
    ///         position's size and the price its close is banded from (`perps`). A mark pushed away from the oracle
    ///         then moves neither price in favour of the person trading shares.
    /// @dev Size (10^szDecimals units) times a perp price (10^(6 - szDecimals) decimals) is USD with 6 decimals, so the
    ///      raw values multiply without scaling.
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

    /// @notice How `exitQuote` prices a withdrawal: `num / den` of every position and balance (the shares burned over
    ///         the supply), the closing bands from `bands` (the VaultFactory), `defaultBand` for positions no market
    ///         names (Agent mode), the platform's taker fee and the vault's close fee, and the exit price `pOut`.
    struct SliceArgs {
        address bands;
        uint16 defaultBand;
        uint16 takerBps;
        uint16 closeFeeBps;
        uint256 num;
        uint256 den;
        uint256 pOut;
    }

    /// @notice A withdrawal's exit (VaultMath.exit) from its share of every position and balance, one slice per
    ///         market (USDC, 6 decimals) at the market's closing band. Strict mode (`strict`): each active perp's
    ///         slice in whole size units at the price its close is banded from (`r.perps`, as `read` packs them).
    ///         Agent mode: each listed perp's slice at its mark, then what is left of the share of the whole perp
    ///         notional (positions on markets the list leaves out) at the default band. Then each tracked token's
    ///         share of its value (`r.spots`). Called on the vault's storage.
    function exitQuote(
        Reading memory r,
        uint32[] storage active,
        TrackedSpot[] storage spots,
        uint32[] memory markets,
        bool strict,
        SliceArgs memory a
    ) external view returns (uint256 gross, uint256 notional, uint256 charge, uint256 paid) {
        uint256 nPerps = strict ? active.length : markets.length + 1;
        uint256[] memory notionals = new uint256[](nPerps + spots.length);
        uint256[] memory bandsBps = new uint256[](nPerps + spots.length);
        if (strict) _strictSlices(r, active, a, notionals, bandsBps);
        else _agentSlices(r, markets, a, notionals, bandsBps);
        for (uint256 i = 0; i < spots.length; i++) {
            notionals[nPerps + i] = Math.mulDiv(r.spots[i], a.num, a.den);
            bandsBps[nPerps + i] = IClosingBands(a.bands).closeBps(uint32(SPOT_ASSET_OFFSET + spots[i].spotIndex));
        }
        return VaultMath.exit(a.num, a.pOut, notionals, bandsBps, a.takerBps, a.closeFeeBps);
    }

    function _strictSlices(
        Reading memory r,
        uint32[] storage active,
        SliceArgs memory a,
        uint256[] memory notionals,
        uint256[] memory bandsBps
    ) private view {
        for (uint256 i = 0; i < active.length; i++) {
            notionals[i] = Math.mulDiv(r.perps[i] >> 128, a.num, a.den) * uint128(r.perps[i]);
            bandsBps[i] = IClosingBands(a.bands).closeBps(active[i]);
        }
    }

    function _agentSlices(
        Reading memory r,
        uint32[] memory markets,
        SliceArgs memory a,
        uint256[] memory notionals,
        uint256[] memory bandsBps
    ) private view {
        uint256 listed;
        for (uint256 i = 0; i < markets.length; i++) {
            uint32 perp = perpIndex(markets[i]);
            int64 szi = PrecompileLib.position(address(this), perp).szi;
            uint256 size = uint64(szi < 0 ? -szi : szi);
            notionals[i] = Math.mulDiv(size * PrecompileLib.markPx(perp), a.num, a.den);
            bandsBps[i] = IClosingBands(a.bands).closeBps(markets[i]);
            listed += notionals[i];
        }
        uint256 share = Math.mulDiv(r.perpNotional, a.num, a.den);
        notionals[markets.length] = share > listed ? share - listed : 0;
        bandsBps[markets.length] = a.defaultBand;
    }

    /// @notice Account value of the main perp dex, where USDC deposited through the CoreDepositWallet lands (knowledge
    ///         X2): USDC, 6 decimals, as of the block's start.
    function mainPerpValue() external view returns (int256) {
        return PrecompileLib.accountMarginSummary(HLConstants.DEFAULT_PERP_DEX, address(this)).accountValue;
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

    /// @dev The value at their oracles of what no sale can take of the tracked spot balances (USDC, 6 decimals): a
    ///      balance whose whole lots are worth less than the exchange minimum in full (`CoreOrders._sellSpot` sends no
    ///      order for it), and the sub-lot rest of any other. A withdrawal is priced without it (`Reading.unsellable`:
    ///      a leaver can be paid only out of what the vault can sell; it stays with the holders who remain, anyone's
    ///      gift included), a deposit with it. Zero for a token whose oracle cannot be read, as `spotValue`.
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

    /// @notice Reverts `QueueOwed` unless the free USDC on HyperCore (spot USDC not held by orders, plus the
    ///         withdrawable perp margin) covers `missing`, the USDC unpaid withdrawals still need beyond HyperEVM, with
    ///         the margin an opening order of `notional` takes on top: its notional over the market's leverage for a
    ///         perp (`asset`), the whole notional for a token buy. Called on the vault's storage (delegatecall).
    /// @param sum The margin the credit window's earlier opening orders take together, `base` the free USDC the first
    ///        of them read (0: none yet): what the free USDC has fallen by since is theirs landed, the rest is still
    ///        on its way (knowledge W5) and counts (review 11 R11-2, review 12 R12-5). A funds request of the block
    ///        changes nothing: what it takes off HyperCore is the queue's own.
    /// @return margin This order's. @return free The free USDC read now (spot USDC not held + withdrawable margin).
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
