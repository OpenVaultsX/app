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

/// @dev Strict mode: a `maxExposureBps` of this (50x) means no exposure cap; nothing higher is accepted.
uint32 constant NO_EXPOSURE_CAP_BPS = 500_000;

/// @dev Share price = USDC per whole share with 18 decimals: assets (6 dec) * PRICE_SCALE / shares (18 dec).
uint256 constant PRICE_SCALE = 1e30;
/// @dev Share price at creation: 1 USDC per share (18 decimals).
uint256 constant INITIAL_PRICE = 1e18;
/// @dev Lowest share price a deposit is taken at (1e-6 USDC): below it the price has too few digits, and a loss of one
///      unit would cost a new depositor a large part of their money.
uint256 constant MIN_DEPOSIT_PRICE = 1e12;
/// @dev `Slice.key` of a token sale: this bit set, the token index in the rest (a perp's key is its order asset id).
uint64 constant SPOT_KEY = 1 << 63;
/// @dev Slice key flag: the close is a buy (a short's). The reference its band was taken from is kept in `ref`.
uint64 constant CLOSE_BUY_KEY = 1 << 62;
/// @dev Slice key flag: the leader ordered on this market (through `placeOrder`) while the round was out and not read
///      yet, so the position's change cannot be told apart: the slice resolves from the band check alone (review 12).
uint64 constant LEADER_TOUCHED_KEY = 1 << 61;
/// @dev Narrowest band a withdrawer may choose for the closes of their share (`withdraw`'s `maxSlippageBps`); the
///      widest is EMERGENCY_PRICE_BAND_BPS. The band is the slippage part of their fixed closing charge.
uint16 constant MIN_WITHDRAW_SLIPPAGE_BPS = 10;
/// @dev Most perp markets an Agent-mode withdrawal may list for its closes: what fits a small block's 2.5M gas budget
///      with each slice's record and the list's check (review 10 finding 19, `R10_AgentWithdrawGas`), and the list
///      is kept for a round that waits (review 11, R11-1).
uint256 constant MAX_WITHDRAW_MARKETS = 10;
/// @dev Furthest below the highest daily checkpoint a slow fall may go before the stop can be called: twice the
///      vault's daily limit, at most this (90%), so a wide limit still stops short of the whole peak.
uint256 constant DRAWDOWN_PEAK_CAP_BPS = 9000;
/// @dev Price band of the closes the stop sends around oracle and mark, how much it widens each hour after the stop,
///      and the widest it gets.
uint256 constant EMERGENCY_BAND_START_BPS = 50;
uint256 constant EMERGENCY_BAND_PER_HOUR_BPS = 50;
uint256 constant EMERGENCY_PRICE_BAND_BPS = 500;
