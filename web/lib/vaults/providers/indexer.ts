import type { Series } from '@/lib/performance/perfSeries';

import type { VaultDetail } from '../detail';

/**
 * The seam for a later read-only indexer (APP_MAP §0.5): no keys, no transactions, and the site must work without it.
 * When one exists, `indexer` answers per vault and `enrichDetail` takes the fields it has exactly (block-exact share
 * price history today; depositors, flows and the account ledger later) in place of the sampled ones. Until then it is
 * null and every page reads the RPC and the info API directly.
 */
export type IndexedVault = {
  /** Share price at every event and every N blocks, oldest first. */
  sharePrice?: Series;
};

export interface IndexerSource {
  vault(address: string): Promise<IndexedVault | null>;
}

/** No indexer is configured: providers use the RPC and the info API only. */
export const indexer: IndexerSource | null = null;

/** The detail with the indexer's exact fields put in; unchanged without an answer. */
export function enrichDetail(detail: VaultDetail, indexed: IndexedVault | null | undefined): VaultDetail {
  const price = indexed?.sharePrice;
  if (!price || price.length < 2) return detail;
  const byPeriod = Object.fromEntries(
    Object.entries(detail.series.byPeriod).map(([period, s]) => {
      const from = s.price?.[0]?.time ?? s.pnl[0]?.time ?? price[0].time;
      return [period, { ...s, price: price.filter((p) => p.time >= from) }];
    }),
  ) as VaultDetail['series']['byPeriod'];
  return { ...detail, series: { ...detail.series, byPeriod, priceSamples: null } };
}
