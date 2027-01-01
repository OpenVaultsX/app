import { parseEther } from 'viem';

import allowlistRules from './allowlist-rules.json';
import { vaultConstants } from '@/lib/contracts/generated/constants';
import { DAY } from '@/lib/math/thresholds';

/**
 * Every value the site hard-codes that changes what a user gets or signs. Contract constants come from the contract
 * sources (lib/contracts/generated/constants.ts); /constants lists both. Purely visual values (chart sizes, storage
 * keys) stay with their components.
 */

/** Hyperliquid's base-tier perp fees in percent, for order previews and fill replays (not a contract rule). */
/** Site-wide maintenance: every page shows the under-construction notice (components/UnderConstruction). */
export const MAINTENANCE = false;

export const HL_TAKER_FEE_PCT = 0.045;
export const HL_MAKER_FEE_PCT = 0.015;
/** Base-tier spot taker fee in percent, as the devnet charges it (SPOT_TAKER_FEE in LocalCore). */
export const HL_SPOT_TAKER_FEE_PCT = 0.07;

/** A deposit reverts if the share price rises more than this above the quote before it lands (maxPrice), in bps. */
export const DEPOSIT_PRICE_ROOM_BPS = 100n;
/** A withdrawal reverts if it would pay more than this below the quote (minAssets), in bps. */
export const WITHDRAW_SLIPPAGE_BPS = 50n;
/** Most perp markets an API vault's withdrawal lists for the closing rounds: the contract's cap (MAX_WITHDRAW_MARKETS,
 *  what fits a small block, finding #19; review 11, R11-1). The largest positions go first; the round leaves the rest
 *  alone (a later call's list can close them). */
export const AGENT_WITHDRAW_MARKETS = Number(vaultConstants.MAX_WITHDRAW_MARKETS);
/** How long a deposit permit signature stays valid, in seconds. */
export const PERMIT_TTL_S = 30n * 60n;

/** Under this a vault counts as closed to deposits (USDC, 6 decimals). */
export const MIN_USEFUL_DEPOSIT = 1_000_000n;
/** Under this NAV (USD) a vault is treated as empty and its returns are not shown. */
export const EMPTY_VAULT_USD = 10;
/** The vault list hides vaults under this TVL (USD) unless asked. */
export const SMALL_TVL_USD = 10_000;

/** A market order is an IOC limit at most this far from the mid (strict vaults: also within 80% of their band). */
export const MARKET_SLIPPAGE = 0.01;

/** Strict mode trading key: how long it stays valid, in seconds (the platform's `maxTraderTtl` is at most 180 days,
 *  MAX_MAX_TRADER_TTL; a day less leaves room for the blocks between reading the chain's time and the transaction
 *  landing). Never past the vault's platform's own `maxTraderTtl` (lib/vaults/leader `traderTtl`). */
export const TRADER_TTL_S = 179 * DAY;
/** HYPE sent to the trading key with Enable trading and with each top-up. */
export const TRADER_GAS_HYPE = parseEther('0.02');
/** Gas of one strict order at most (OpenVault.placeOrder in the tests); a cancel costs less. */
export const ORDER_GAS = 450_000n;
/** Below this many orders of gas left, the terminal offers a top-up. */
export const TRADER_LOW_ORDERS = 50;

/** Gas a HyperEVM small block holds (knowledge W9). A showcase save is sent with at most this much (less a margin), so
 *  a long profile still lands in the next second instead of waiting for a big block. */
export const SMALL_BLOCK_GAS = 3_000_000n;

/** Public IPFS gateway for showcase avatars given as ipfs:// (browsers cannot open ipfs:// themselves). */
export const IPFS_GATEWAY = 'https://ipfs.io/ipfs/';

/** HYPE a vault keeps on HyperCore to pay for moving USDC back to HyperEVM: hidden from its trading balances. */
export const CORE_GAS_HYPE = 0.1;

/** What scripts/allowlist.py lets the platform allow for strict vaults (it reads this file). */
export const ALLOWLIST_RULES = allowlistRules;
