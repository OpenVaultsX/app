import type { ChartPeriod, PerfSeries } from '@/lib/math/perfSeries';
import type { PortfolioScope } from '@/lib/math/portfolio';
import type { CoreAccountView } from '@/lib/types/core';

import type { VaultKind } from './kinds';
import type { GapReason } from './stats';

/**
 * VaultDetail: the full picture of one vault for its page (and the account parts of Studio and the terminal), the same
 * type for all three kinds (APP_MAP §0.3). This is the first slice: the chart series and the HyperCore account. The
 * rest of §0.3 (fills, funding, ledger, depositors, terms, NAV breakdown) joins as the pages move onto it.
 * Components render this type only; which request fills a field, and why one is missing, lives in the provider.
 */

/** Where a vault's chart comes from: the account's `portfolio`, share-price samples read from HyperEVM blocks, or (later)
 *  a read-only indexer. */
export type SeriesSource = 'portfolio' | 'chain-samples' | 'indexer';

export type DetailSeries = {
  /** The chart lines for each period (pnl, value, index; `price` for our vaults). */
  byPeriod: Record<ChartPeriod, PerfSeries>;
  /** Where pnl / value / index come from. */
  source: SeriesSource;
  /** Which `portfolio` windows (perp only, or spot included); null when the source is not `portfolio`. */
  scope: PortfolioScope | null;
  /** Share-price samples asked for and failed (our vaults); null for Hyperliquid's. */
  priceSamples: { asked: number; failed: number } | null;
  /** 'loading' until the first answer; 'error' when no source answered (the chart says so, it never shows "no history"). */
  status: 'ready' | 'loading' | 'error';
};

/** The leader's account set-up as the API knows it (API vaults). */
export type LeaderData = {
  /** The platform referral code on the vault's account: 'set' (with its code), 'missing', 'notApplicable' (Hyperliquid
   *  would not take it for this vault), or still loading / not used. */
  referral:
    | { status: 'set'; code: string }
    | { status: 'missing' }
    | { status: 'notApplicable' }
    | { status: 'loading' | 'off' };
};

/** Fields of VaultDetail that can carry a gap reason. */
export type DetailField = 'series' | 'account' | 'sharePrice' | 'leader';

export type VaultDetail = {
  kind: VaultKind;
  series: DetailSeries;
  /** The HyperCore account at the vault's address: main dex and every HIP-3 dex read (useCoreAccount). */
  account: CoreAccountView | null;
  leader: LeaderData | null;
  gaps: Partial<Record<DetailField, GapReason>>;
};
