// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

import {PrecompileLib} from "@hyper-evm-lib/src/PrecompileLib.sol";
import {HLConstants} from "@hyper-evm-lib/src/common/HLConstants.sol";

import {IOpenVault} from "../interfaces/IOpenVault.sol";
import {TrackedSpot} from "../types/VaultTypes.sol";

/// @title CoreValuation
/// @notice Reads the vault's HyperCore account through precompiles and values it in USDC (6 decimals).
/// @dev External library: runs via DELEGATECALL, so `address(this)` is the vault. Every precompile failure reverts —
///      an unreadable balance is never counted as zero.
library CoreValuation {
    /// @dev Gas for a precompile read that may fail: its cost is 2000 + 65 per byte of input and output.
    uint256 internal constant PRECOMPILE_GAS = 30_000;

    /// @dev Basis points: 10,000 = 100%.
    uint256 internal constant BPS = 10_000;
    /// @dev Non-USDC spot tokens are valued at the spot price minus this haircut: undercount, never overcount.
    uint256 internal constant SPOT_HAIRCUT_BPS = 1000;
    /// @dev USDC's token index on HyperCore.
    uint64 internal constant USDC_TOKEN = 0;

    event SpotTracked(uint64 indexed token, uint64 spotIndex);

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
        emit SpotTracked(spot.token, spot.spotIndex);
    }

    /// @notice Value of the HyperCore account: spot USDC + perp account value of every listed dex + tracked spot
    ///         tokens (with haircut) + equity in HyperCore vaults such as HLP.
    function coreValue(uint32[] storage dexes, TrackedSpot[] storage spots, address[] storage vaults)
        external
        view
        returns (int256 value)
    {
        address self = address(this);
        // Core spot USDC has 8 decimals. USDC the API key borrowed shows in the balance; the debt comes off.
        value = int256(uint256(PrecompileLib.spotBalance(self, USDC_TOKEN).total) / 100)
            - int256(uint256(borrowed(self, USDC_TOKEN)) / 100);

        for (uint256 i = 0; i < dexes.length; i++) {
            value += PrecompileLib.accountMarginSummary(dexes[i], self).accountValue;
        }
        for (uint256 i = 0; i < spots.length; i++) {
            value += int256(spotValue(spots[i]));
        }
        for (uint256 i = 0; i < vaults.length; i++) {
            value += int256(uint256(PrecompileLib.userVaultEquity(self, vaults[i]).equity));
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

    /// @notice What closing a share of the account would sell: the notional of every perp position on the vault's
    ///         dexes plus tracked spot balances (USDC, 6 decimals).
    function closableValue(uint32[] storage dexes, TrackedSpot[] storage spots) external view returns (uint256 value) {
        address self = address(this);
        for (uint256 i = 0; i < dexes.length; i++) {
            value += PrecompileLib.accountMarginSummary(dexes[i], self).ntlPos;
        }
        for (uint256 i = 0; i < spots.length; i++) {
            value += spotValue(spots[i]);
        }
    }

    /// @notice Value of a tracked spot token balance in USDC (6 decimals), at its perp's oracle price; zero while that
    ///         oracle cannot be read (deposits wait meanwhile, see `spotOraclesOk`).
    function spotValue(TrackedSpot memory spot) public view returns (uint256) {
        uint64 balance = PrecompileLib.spotBalance(address(this), spot.token).total;
        if (balance == 0) return 0;
        uint8 weiDecimals = PrecompileLib.tokenInfo(spot.token).weiDecimals;
        // Both prices are 1e8 × USD per whole token; dividing by 1e2 more brings the value to USDC's 6 decimals.
        uint256 px = spotPriceE8(spot);
        uint256 value = Math.mulDiv(balance, px, 10 ** (weiDecimals + 2));
        // Every tracked token has a perp oracle (factory-allowed pairs only); one without would not be priced.
        return spot.oracle != 0 ? value : 0;
    }

    /// @notice Price of a spot token (1e8 × USD per whole token): the oracle of the same coin's perp when it has one
    ///         (tracked tokens always do), which a push on the spot book cannot move (knowledge M1, M3), or 0 while
    ///         it cannot be read; otherwise the spot price, used only to sell untracked tokens after a stop.
    function spotPriceE8(TrackedSpot memory spot) internal view returns (uint256) {
        return spot.oracle != 0 ? tryOracleE8(spot.oracle - 1) : PrecompileLib.normalizedSpotPx(spot.spotIndex);
    }

    /// @notice Whether every tracked spot token's oracle can be read.
    function spotOraclesOk(TrackedSpot[] storage spots) external view returns (bool) {
        for (uint256 i = 0; i < spots.length; i++) {
            if (tryOracleE8(spots[i].oracle - 1) == 0) return false;
        }
        return true;
    }

    /// @notice `oracleE8`, or 0 if the oracle precompile fails. A failing precompile uses up all the gas it is given
    ///         (knowledge P3), so it gets a fixed allowance: a broken oracle values its token at zero instead of
    ///         freezing every NAV read, and with it every withdrawal and the stop.
    function tryOracleE8(uint32 asset) internal view returns (uint256) {
        uint32 perp = perpIndex(asset);
        (bool ok, bytes memory result) =
            HLConstants.ORACLE_PX_PRECOMPILE_ADDRESS.staticcall{gas: PRECOMPILE_GAS}(abi.encode(perp));
        if (!ok || result.length < 32) return 0;
        return uint256(abi.decode(result, (uint64))) * 10 ** (2 + PrecompileLib.perpAssetInfo(perp).szDecimals);
    }

    /// @notice Realised USD of the perp accounts: `rawUsd` of every dex (account value without the positions' value at
    ///         the mark, so a price move does not change it; knowledge P1).
    function rawUsd(uint32[] storage dexes) external view returns (int256 value) {
        for (uint256 i = 0; i < dexes.length; i++) {
            value += PrecompileLib.accountMarginSummary(dexes[i], address(this)).rawUsd;
        }
    }

    /// @notice Notional of the perp positions on every dex (USDC, 6 decimals).
    function perpNotional(uint32[] storage dexes) external view returns (uint256 value) {
        for (uint256 i = 0; i < dexes.length; i++) {
            value += PrecompileLib.accountMarginSummary(dexes[i], address(this)).ntlPos;
        }
    }

    /// @notice Whether nothing is left to close: the positions of each dex, each tracked spot balance and each
    ///         HyperCore vault equity below `dust` (USDC), which HyperCore would not take as an order (knowledge X9).
    function onlyDust(uint32[] storage dexes, TrackedSpot[] storage spots, address[] storage vaults, uint256 dust)
        external
        view
        returns (bool)
    {
        for (uint256 i = 0; i < dexes.length; i++) {
            if (PrecompileLib.accountMarginSummary(dexes[i], address(this)).ntlPos >= dust) return false;
        }
        for (uint256 i = 0; i < spots.length; i++) {
            if (spotValue(spots[i]) >= dust) return false;
        }
        for (uint256 i = 0; i < vaults.length; i++) {
            if (PrecompileLib.userVaultEquity(address(this), vaults[i]).equity >= dust) return false;
        }
        return true;
    }

    /// @notice Base token of spot market `spotIndex`. Reverts unless the market exists and is quoted in USDC.
    function spotToken(uint64 spotIndex) external view returns (uint64 token) {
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
        return asset >= 100_000 ? asset - 100_000 : asset;
    }
}
