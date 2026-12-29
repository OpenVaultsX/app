import type { IndexerClient } from '@/lib/indexer/client';

import type { DirectReads } from './reads';

/**
 * The data-source protocol (docs/design/APP_MAP.md "Data sources"). Every entity the pages need (vault records,
 * depositors, activity, fills, funding, positions, series, platform totals) has one typed interface: an input, a
 * normalised domain model (lib/data/model.ts: the shapes the components already render) and an ordered chain of
 * sources that produce it. A source is either the read-only indexer (`indexer`, when `NEXT_PUBLIC_INDEXER_URL` is
 * set) or the direct reads (`direct`: contract reads, the info API, event logs). The resolver (resolver.ts) asks the
 * first source that serves the input and is not in a cool-down, and goes on to the next on an error, a timeout or an
 * answer older than the entity's freshness rule. Components and page hooks see only the entity hooks (hooks.ts) and
 * the answer's `source` and `asOf`; which request filled a field lives here.
 */

export type SourceId = 'indexer' | 'direct';

export type EntityName =
  'vaults' | 'vault' | 'depositors' | 'activity' | 'fills' | 'funding' | 'positions' | 'series' | 'platform' | 'trades';

/** What a source answers: the domain model and when the data was read (unix seconds; null when the source cannot say). */
export type Answer<T> = { data: T; asOf: number | null };

/** One page of a paged entity. `next` is the source's own cursor (opaque to everyone else); null: no more rows. */
export type Page<T> = { rows: T[]; next: string | null; asOf: number | null };

/** What every read may use: the direct reads (shared react-query cache behind them) and the indexer's client. */
export type ReadEnv = { reads: DirectReads; indexer: IndexerClient | null };

/** The environment plus the request's clock (unix seconds) and its abort signal (the resolver's timeout). */
export type ReadContext = ReadEnv & { now: number; signal: AbortSignal };

export interface DataSource<I, T> {
  readonly id: SourceId;
  /** Milliseconds the resolver waits for this source; the entity's default when unset. */
  readonly timeoutMs?: number;
  /** Whether the source can serve this input at all (the indexer is off, the devnet has no Hyperliquid account). A
   *  source that cannot is left out of the chain for the request, not blamed for it. */
  serves(input: I, env: ReadEnv): boolean;
  read(input: I, ctx: ReadContext): Promise<Answer<T>>;
}

export interface PagedSource<I, T> {
  readonly id: SourceId;
  readonly timeoutMs?: number;
  serves(input: I, env: ReadEnv): boolean;
  /** The first page for a null cursor, else the page after the cursor this source gave. */
  page(input: I, cursor: string | null, ctx: ReadContext): Promise<Page<T>>;
}

type EntityRules = {
  name: EntityName;
  /** An answer whose `asOf` is older than this (seconds) is stale: the next source is asked, and the stale answer
   *  is shown only when nothing else answers. Null: age never matters for this entity. */
  maxAgeS: number | null;
  /** Default wait per source, milliseconds. */
  timeoutMs: number;
};

export type Entity<I, T> = EntityRules & { chain: readonly DataSource<I, T>[] };
export type PagedEntity<I, T> = EntityRules & { chain: readonly PagedSource<I, T>[] };

export type Outcome = 'answered' | 'stale' | 'failed' | 'timeout' | 'miss' | 'open' | 'unserved';
export type Attempt = { source: SourceId; outcome: Outcome; detail?: string };

export type Resolved<T> = Answer<T> & {
  /** Which source answered. */
  source: SourceId;
  /** The answer is older than the entity allows and nothing fresher answered. */
  stale: boolean;
  attempts: Attempt[];
};

/** A paging cursor is bound to the source that produced it: the next page can only come from that source. */
export type PageCursor = { source: SourceId; cursor: string };

export type ResolvedPage<T> = Page<T> & {
  source: SourceId;
  stale: boolean;
  attempts: Attempt[];
  nextCursor: PageCursor | null;
};

/** A source that cannot answer this input (not found, no such metric): the next source is asked and the source's
 *  health is not touched. Anything else thrown is a failure that opens the source's circuit. */
export class SourceMiss extends Error {
  constructor(message = 'not served') {
    super(message);
    this.name = 'SourceMiss';
  }
}

/** No source in the chain answered. */
export class NoSourceError extends Error {
  readonly entity: EntityName;
  readonly attempts: Attempt[];

  constructor(entity: EntityName, attempts: Attempt[]) {
    super(`${entity}: no source answered (${attempts.map((a) => `${a.source} ${a.outcome}`).join(', ')})`);
    this.name = 'NoSourceError';
    this.entity = entity;
    this.attempts = attempts;
  }
}

/** The source a paging cursor was bound to stopped answering: paging starts over from the first page. */
export class PagingLost extends Error {
  readonly source: SourceId;

  constructor(source: SourceId, cause?: unknown) {
    super(`${source}: paging lost`, cause === undefined ? undefined : { cause });
    this.name = 'PagingLost';
    this.source = source;
  }
}
