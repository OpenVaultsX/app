/**
 * One sync status per view. A page's figures come from two places that answer at different times: HyperEVM (contract
 * reads over the public RPC, batched and retried) and Hyperliquid (the info API, the stats file, the account's
 * streams), plus the read-only indexer when `NEXT_PUBLIC_INDEXER_URL` answers. Each view says what it needs as a
 * `SyncInput`; `syncStatus` turns that into what the notice bar shows and what the figures may do. "Not answered yet"
 * is never zero: a figure waits for its source (both sources when it mixes them) and keeps its last good value when
 * a refresh fails.
 */

export type SourceName = 'hyperevm' | 'hyperliquid' | 'indexer';

/** Which data source (lib/data) answered a view's entities: the indexer, the direct reads, or some of each. */
export type AnsweredBy = 'indexer' | 'direct' | 'mixed';

export type SourceState = {
  /** A good answer exists (react-query keeps it through failed refreshes). */
  answered: boolean;
  /** A read is running now: the first one or a refresh. */
  fetching: boolean;
  /** The latest attempt failed; the data shown, if any, is the last good answer. */
  failed: boolean;
  /** When the last good answer came, unix ms; null when unknown. */
  updatedAt: number | null;
};

/** What a view reads: a source left out or null is one the view does not need. `via` names the data source that
 *  answered the view's entities (lib/data), when the view reads any. */
export type SyncInput = Partial<Record<SourceName, SourceState | null | undefined>> & { via?: AnsweredBy | null };

export type PartState = 'waiting' | 'done' | 'retrying';

export type SyncStatus = {
  /** `syncing`: a needed source has not answered yet. `stale`: every source answered once, a refresh failed. */
  phase: 'syncing' | 'synced' | 'stale';
  /** The HyperEVM and Hyperliquid parts the view needs, in that order, each ticking off as it answers. */
  parts: { name: Exclude<SourceName, 'indexer'>; state: PartState }[];
  /** The indexer answered: the status is "via indexer" and `syncedAt` is its timestamp. */
  via: 'indexer' | null;
  /** Which data source answered the page's entities (lib/data); null before any did or where the page reads none. */
  source: AnsweredBy | null;
  /** When the picture was last whole (the oldest good answer among the parts), unix ms; null until then. */
  syncedAt: number | null;
  /** A refresh of an answered source is running. */
  refreshing: boolean;
  /** Which figures may show: from one source once it answered; from both only once both did. */
  ready: { hyperevm: boolean; hyperliquid: boolean; both: boolean };
};

/** The shape react-query gives back, as far as the status needs it. */
export type QueryLike = {
  data?: unknown;
  isError: boolean;
  isFetching: boolean;
  dataUpdatedAt?: number;
};

/** A source state from one query. */
export function fromQuery(query: QueryLike): SourceState {
  const answered = query.data !== undefined;
  return {
    answered,
    fetching: query.isFetching,
    failed: query.isError,
    updatedAt: answered && query.dataUpdatedAt ? query.dataUpdatedAt : null,
  };
}

/** A source that has answered (or not), without a query behind it: a flag the hook already has. */
export function settled(answered: boolean, options: Partial<Omit<SourceState, 'answered'>> = {}): SourceState {
  return {
    answered,
    fetching: options.fetching ?? false,
    failed: options.failed ?? false,
    updatedAt: options.updatedAt ?? null,
  };
}

/**
 * Several reads of one source as one state: answered once all have, fetching or failed when any is, synced at the
 * oldest good answer. Null when nothing is given (the source is not needed).
 */
export function mergeStates(states: readonly (SourceState | null | undefined)[]): SourceState | null {
  const given = states.filter((s): s is SourceState => Boolean(s));
  if (!given.length) return null;
  const times = given.map((s) => s.updatedAt).filter((t): t is number => t !== null);
  return {
    answered: given.every((s) => s.answered),
    fetching: given.some((s) => s.fetching),
    failed: given.some((s) => s.failed),
    updatedAt: times.length === given.length ? Math.min(...times) : null,
  };
}

/** The reports of every component on a page as one input (the sidebar's and the page's). */
export function mergeInputs(inputs: readonly SyncInput[]): SyncInput {
  const names: SourceName[] = ['hyperevm', 'hyperliquid', 'indexer'];
  const out: SyncInput = {};
  for (const name of names) {
    const merged = mergeStates(inputs.map((input) => input[name]));
    if (merged) out[name] = merged;
  }
  const vias = new Set(inputs.map((input) => input.via).filter((v): v is AnsweredBy => Boolean(v)));
  if (vias.size) out.via = vias.size === 1 ? [...vias][0] : 'mixed';
  return out;
}

const partState = (s: SourceState): PartState =>
  !s.answered ? (s.failed ? 'retrying' : 'waiting') : s.failed ? 'retrying' : 'done';

/** The status of a view from what it reads. */
export function syncStatus(input: SyncInput): SyncStatus {
  const needed = (['hyperevm', 'hyperliquid'] as const).flatMap((name) => {
    const s = input[name];
    return s ? [{ name, source: s }] : [];
  });
  const parts = needed.map(({ name, source }) => ({ name, state: partState(source) }));
  const answered = needed.every(({ source }) => source.answered);
  const failed = needed.some(({ source }) => source.failed);
  const indexer = input.indexer?.answered ? input.indexer : null;
  const own = mergeStates(needed.map(({ source }) => source));
  const isReady = (name: 'hyperevm' | 'hyperliquid') => {
    const s = input[name];
    return !s || s.answered;
  };
  return {
    phase: !answered ? 'syncing' : failed ? 'stale' : 'synced',
    parts,
    via: indexer ? 'indexer' : null,
    source: input.via ?? (indexer ? 'indexer' : null),
    syncedAt: indexer ? indexer.updatedAt : answered ? (own?.updatedAt ?? null) : null,
    refreshing: needed.some(({ source }) => source.answered && source.fetching),
    ready: {
      hyperevm: isReady('hyperevm'),
      hyperliquid: isReady('hyperliquid'),
      both: isReady('hyperevm') && isReady('hyperliquid'),
    },
  };
}

/** Whole seconds since `at`, never negative. */
export function secondsSince(at: number, nowMs: number): number {
  return Math.max(0, Math.floor((nowMs - at) / 1000));
}
