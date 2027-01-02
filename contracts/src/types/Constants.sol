// SPDX-License-Identifier: BUSL-1.1
pragma solidity 0.8.28;

// Values the vault, its modules, the libraries and the factories share. A library cannot read a contract's constants,
// so each is declared once here, at file level; a contract that exposes one as a public getter sets it to this value.

/// @dev Basis points: 10,000 = 100%.
uint256 constant BPS = 10_000;
/// @dev Millionths: 1,000,000 = 100% (the platform entry fee's unit, so it can be set below 0.01%).
uint256 constant PPM = 1_000_000;

/// @dev USDC's token index on HyperCore.
uint64 constant USDC_TOKEN = 0;

/// @dev HyperCore account mode with separate spot, perp and dex balances, which the NAV formula assumes.
uint8 constant ABSTRACTION_STANDARD = 1;

/// @dev Order asset ids: perps below 10000, spot pairs 10000 + spot index, HIP-3 perps from 100000.
uint32 constant SPOT_ASSET_OFFSET = 10_000;
/// @dev HIP-3 perps have order asset ids 100000 + dex * 10000 + index.
uint32 constant HIP3_ASSET_OFFSET = 100_000;
/// @dev Order asset ids of one HIP-3 dex (its perps' indexes).
uint32 constant HIP3_DEX_ASSETS = 10_000;

/// @dev HyperCore refuses orders below 10 USD notional (knowledge X9), except a reduce-only order closing a whole
///      position (USDC, 6 decimals).
uint256 constant MIN_ORDER_USD = 10e6;

/// @dev After a stop, closing what is left of a market again (`emergencyClose`) or selling the next step of an
///      untracked spot token (`sellUntrackedSpot`) waits at least this long.
uint256 constant EMERGENCY_STEP_DELAY = 1 minutes;
/// @dev After a stop, an untracked spot token is sold this share at a time (`sellUntrackedSpot`).
uint256 constant UNTRACKED_STEP_BPS = 2500;
/// @dev How far the highest spot price seen for a token (`sellUntrackedSpot`'s floor) falls at each of its sales when
///      the price now is lower (bps): a book pushed down for a moment sells at most this much lower, and a real fall, or
///      a peak pumped for a block, no longer keeps the sales above the book for good (review 19, R19-2).
uint256 constant UNTRACKED_PEAK_DECAY_BPS = 100;
/// @dev After a stop, the first distribution round waits at most this long for the tracked spot tokens to be sold:
///      then it shares the USDC with tokens left, whose sales are paid in later rounds (review 19, R19-2). Perps and
///      HyperCore vaults are still waited for.
uint256 constant TOKEN_SALE_WAIT = 7 days;

/// @dev Strict mode: a `maxExposureBps` of this (50x) means no exposure cap; nothing higher is accepted.
uint32 constant NO_EXPOSURE_CAP_BPS = 500_000;

/// @dev Share price = USDC per whole share with 18 decimals: assets (6 dec) * PRICE_SCALE / shares (18 dec).
uint256 constant PRICE_SCALE = 1e30;
/// @dev Share price at creation: 1 USDC per share (18 decimals).
uint256 constant INITIAL_PRICE = 1e18;
/// @dev Lowest share price a deposit is taken at (1e-6 USDC): below it the price has too few digits, and a loss of one
///      unit would cost a new depositor a large part of their money.
uint256 constant MIN_DEPOSIT_PRICE = 1e12;
/// @dev Bounds of a market's closing band (`VaultFactory.closeBps`), the price band of the closing rounds' reduce-only
///      IOCs on it in basis points: the narrowest, and the widest (the emergency band's widest).
uint16 constant MIN_CLOSE_BPS = 10;
uint16 constant MAX_CLOSE_BPS = 500;
/// @dev One, as a fraction of the positions a closing round takes (`RoundWalk.fraction`, `CloseArgs.den`).
uint256 constant FRACTION_ONE = 1e18;
/// @dev What a closing round closes beyond the queue's shortfall (bps of it), for the fills' fee and the rounding of
///      the sizes, so one round frees what the queue needs.
uint256 constant ROUND_BUFFER_BPS = 50;
/// @dev USDC HyperEVM keeps while shares wait in the withdrawal queue (6 decimals): a sliver the rounding of a payment
///      leaves is paid from it rather than asked for as dust.
uint256 constant MIN_FUNDS_REQUEST_USD = 1e6;
/// @dev Most perp markets an Agent-mode withdrawal may list for the closing rounds: what fits a small block's 2.5M gas
///      budget with the list's check.
uint256 constant MAX_WITHDRAW_MARKETS = 10;
/// @dev Furthest below the highest daily checkpoint a slow fall may go before the stop can be called: twice the
///      vault's daily limit, at most this (90%), so a wide limit still stops short of the whole peak.
uint256 constant DRAWDOWN_PEAK_CAP_BPS = 9000;
/// @dev Price band of the closes the stop sends around oracle and mark, how much it widens each hour after the stop,
///      and the widest it gets.
uint256 constant EMERGENCY_BAND_START_BPS = 50;
uint256 constant EMERGENCY_BAND_PER_HOUR_BPS = 50;
uint256 constant EMERGENCY_PRICE_BAND_BPS = 500;
