import { IndexerClient } from '@/lib/indexer/client';

/**
 * The indexer source's configuration: opt-in through `NEXT_PUBLIC_INDEXER_URL`. Without
 * it the source serves nothing and every entity resolves to its direct source; with it, the freshness rules below
 * decide when an answer is too old to use.
 */

export const indexerUrl = (process.env.NEXT_PUBLIC_INDEXER_URL ?? '').trim().replace(/\/$/, '');
export const indexerEnabled = indexerUrl.length > 0;

/** "Now" parts of a record (where the money is, the queue, actions, alerts) are dropped when older than this. */
export const INDEXER_STALE_S = 120;
/** The past (records, rows, series) is used up to this age; older answers are stale and the direct source is asked. */
export const INDEXER_HISTORY_STALE_S = 3600;
/** How long one request may take before the resolver goes on to the direct source. */
export const INDEXER_TIMEOUT_MS = 2000;

/** The client every entity shares; null when the indexer is off. */
export const indexerClient: IndexerClient | null = indexerEnabled
  ? new IndexerClient({ baseUrl: indexerUrl, timeoutMs: INDEXER_TIMEOUT_MS })
  : null;
