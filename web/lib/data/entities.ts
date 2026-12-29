import {
  DIRECT_TIMEOUT_MS,
  directActivity,
  directDepositors,
  directFills,
  directFunding,
  directPlatform,
  directPositions,
  directSeries,
  directVault,
  directVaults,
} from './direct/sources';
import { INDEXER_HISTORY_STALE_S, INDEXER_STALE_S, indexerEnabled } from './indexer/client';
import {
  indexerActivity,
  indexerDepositors,
  indexerFills,
  indexerFunding,
  indexerPlatform,
  indexerPositions,
  indexerSeries,
  indexerTrades,
  indexerVault,
  indexerVaults,
} from './indexer/sources';
import type {
  ActivityInput,
  DepositorsInput,
  FillsInput,
  FundingInput,
  PlatformInput,
  PositionsInput,
  SeriesInput,
  TradesInput,
  VaultInput,
  VaultsInput,
} from './inputs';
import type {
  ActivityItem,
  DepositorRow,
  Fill,
  FundingRow,
  PlatformSummary,
  PositionRow,
  Series,
  TradeRow,
  VaultRecord,
} from './model';
import type { Entity, PagedEntity, SourceId } from './protocol';

/**
 * The entities and their chains: the indexer first (it serves only when `NEXT_PUBLIC_INDEXER_URL` is set), the
 * direct reads after it. Freshness: an indexer answer whose data is older than an hour is stale for every entity
 * (the resolver then asks the direct source); the "now" parts of a record have their own two-minute rule inside
 * the indexer source (indexer/sources.ts). The direct source's answers are as of the request, never stale.
 */

const RECORD_RULES = { maxAgeS: INDEXER_HISTORY_STALE_S, timeoutMs: DIRECT_TIMEOUT_MS } as const;

export const vaultsEntity: Entity<VaultsInput, VaultRecord[]> = {
  name: 'vaults',
  chain: [indexerVaults, directVaults],
  ...RECORD_RULES,
};

export const vaultEntity: Entity<VaultInput, VaultRecord> = {
  name: 'vault',
  chain: [indexerVault, directVault],
  ...RECORD_RULES,
};

export const depositorsEntity: PagedEntity<DepositorsInput, DepositorRow> = {
  name: 'depositors',
  chain: [indexerDepositors, directDepositors],
  ...RECORD_RULES,
};

export const activityEntity: PagedEntity<ActivityInput, ActivityItem> = {
  name: 'activity',
  chain: [indexerActivity, directActivity],
  ...RECORD_RULES,
};

export const fillsEntity: PagedEntity<FillsInput, Fill> = {
  name: 'fills',
  chain: [indexerFills, directFills],
  ...RECORD_RULES,
};

export const fundingEntity: Entity<FundingInput, FundingRow[]> = {
  name: 'funding',
  chain: [indexerFunding, directFunding],
  ...RECORD_RULES,
};

/** Positions are live figures: the indexer's snapshot counts only while two minutes old; else the account is read. */
export const positionsEntity: Entity<PositionsInput, PositionRow[]> = {
  name: 'positions',
  chain: [indexerPositions, directPositions],
  maxAgeS: 120,
  timeoutMs: DIRECT_TIMEOUT_MS,
};

export const seriesEntity: Entity<SeriesInput, Series> = {
  name: 'series',
  chain: [indexerSeries, directSeries],
  ...RECORD_RULES,
};

export const platformEntity: Entity<PlatformInput, PlatformSummary> = {
  name: 'platform',
  chain: [indexerPlatform, directPlatform],
  ...RECORD_RULES,
};

/** Trades are "now" data with one source: the indexer, or nothing (the feed is not shown without it). */
export const tradesEntity: PagedEntity<TradesInput, TradeRow> = {
  name: 'trades',
  chain: [indexerTrades],
  maxAgeS: INDEXER_STALE_S,
  timeoutMs: DIRECT_TIMEOUT_MS,
};

/** The sources this deployment has, in chain order. */
export const configuredSources: readonly SourceId[] = indexerEnabled ? ['indexer', 'direct'] : ['direct'];
