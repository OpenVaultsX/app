import type { Address } from 'viem';

import type { SeriesMetric, VaultRef } from './model';

/** The inputs of the entities (protocol.ts): what a page names when it asks. Primitives only, so a query key is their
 *  JSON (hooks.ts). */

/** Every vault's record. The indexer lists every vault it knows; the direct source has records for ours only (the
 *  native vaults' figures come from Hyperliquid's API through direct/stats.ts). */
export type VaultsInput = { ours: VaultRef[] };
export type VaultInput = VaultRef;
/** Rows a page asks for at a time (the indexer caps a page at 1000; the direct source answers in one page). */
export type DepositorsInput = VaultRef & { limit: number };
export type ActivityInput = { address: Address; limit: number };
export type FillsInput = { address: Address; limit: number };
/** Funding payments from `fromMs` (unix ms) to now. */
export type FundingInput = { address: Address; fromMs: number };
export type PositionsInput = { address: Address };
export type SeriesInput = VaultRef & { metric: SeriesMetric };
export type PlatformInput = Record<string, never>;
/** Trades newest first: the large ones of every vault, or one vault's (`all`: every trade of it, not only the large). */
export type TradesInput = { limit: number; vault?: Address; all?: boolean; perVault?: number };
