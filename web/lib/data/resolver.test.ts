import { describe, expect, it } from 'vitest';

import { SourceHealth } from './health';
import {
  NoSourceError,
  PagingLost,
  SourceMiss,
  type DataSource,
  type Entity,
  type PagedEntity,
  type PagedSource,
  type ReadEnv,
} from './protocol';
import { resolve, resolvePage } from './resolver';

const NOW_MS = 1_800_000_000_000;
const NOW = NOW_MS / 1000;
const env = { reads: {}, indexer: null } as unknown as ReadEnv;

type Behaviour =
  | { answer: number; asOf?: number | null }
  | { fail: string }
  | { miss: true }
  | { hang: true }
  | { pages: Record<string, { rows: number[]; next: string | null }> };

/** A source scripted to answer, fail, miss or hang; `calls` counts what the resolver asked of it. */
function source(id: 'indexer' | 'direct', behaviour: Behaviour, serves = true) {
  const calls: string[] = [];
  const src: DataSource<string, number> & PagedSource<string, number> & { calls: string[] } = {
    id,
    calls,
    serves: () => serves,
    timeoutMs: 50,
    async read(input, ctx) {
      calls.push(input);
      if ('fail' in behaviour) throw new Error(behaviour.fail);
      if ('miss' in behaviour) throw new SourceMiss('unknown');
      if ('hang' in behaviour)
        return new Promise((_resolve, reject) =>
          ctx.signal.addEventListener('abort', () => reject(new Error('aborted'))),
        );
      if ('pages' in behaviour) throw new Error('not a plain source');
      return { data: behaviour.answer, asOf: behaviour.asOf === undefined ? NOW : behaviour.asOf };
    },
    async page(input, cursor) {
      calls.push(`${input}@${cursor ?? 'first'}`);
      if ('fail' in behaviour) throw new Error(behaviour.fail);
      if (!('pages' in behaviour)) throw new Error('not a paged source');
      const page = behaviour.pages[cursor ?? 'first'];
      if (!page) throw new Error(`no page ${cursor}`);
      return { rows: page.rows, next: page.next, asOf: NOW };
    },
  };
  return src;
}

const entity = (chain: DataSource<string, number>[], maxAgeS: number | null = 3600): Entity<string, number> => ({
  name: 'vault',
  chain,
  maxAgeS,
  timeoutMs: 50,
});

describe('resolve: fallback order', () => {
  it('takes the first source that answers and reports it with its asOf', async () => {
    const indexer = source('indexer', { answer: 1, asOf: NOW - 10 });
    const direct = source('direct', { answer: 2 });
    const out = await resolve(entity([indexer, direct]), 'v', { env, nowMs: NOW_MS, health: new SourceHealth() });
    expect(out).toMatchObject({ data: 1, source: 'indexer', asOf: NOW - 10, stale: false });
    expect(out.attempts).toEqual([{ source: 'indexer', outcome: 'answered' }]);
    expect(direct.calls).toEqual([]);
  });

  it('falls back to the next source on an error, and leaves a source out that does not serve the input', async () => {
    const indexer = source('indexer', { fail: 'ECONNREFUSED' });
    const direct = source('direct', { answer: 2 });
    const out = await resolve(entity([indexer, direct]), 'v', { env, nowMs: NOW_MS, health: new SourceHealth() });
    expect(out.source).toBe('direct');
    expect(out.attempts.map((a) => a.outcome)).toEqual(['failed', 'answered']);
    const off = source('indexer', { answer: 1 }, false);
    const viaDirect = await resolve(entity([off, direct]), 'v', { env, nowMs: NOW_MS, health: new SourceHealth() });
    expect(viaDirect.source).toBe('direct');
    expect(viaDirect.attempts[0]).toEqual({ source: 'indexer', outcome: 'unserved' });
    expect(off.calls).toEqual([]);
  });

  it('a miss (not found) moves on without blaming the source', async () => {
    const health = new SourceHealth();
    const indexer = source('indexer', { miss: true });
    const out = await resolve(entity([indexer, source('direct', { answer: 2 })]), 'v', { env, nowMs: NOW_MS, health });
    expect(out.source).toBe('direct');
    expect(out.attempts[0].outcome).toBe('miss');
    expect(health.isOpen('indexer', NOW_MS)).toBe(false);
  });

  it('throws NoSourceError with every attempt when nothing answers', async () => {
    const chain = [source('indexer', { fail: 'down' }), source('direct', { fail: 'rpc' })];
    const err = await resolve(entity(chain), 'v', { env, nowMs: NOW_MS, health: new SourceHealth() }).catch((e) => e);
    expect(err).toBeInstanceOf(NoSourceError);
    expect((err as NoSourceError).attempts.map((a) => `${a.source}:${a.outcome}`)).toEqual([
      'indexer:failed',
      'direct:failed',
    ]);
  });
});

describe('resolve: timeout', () => {
  it('gives up on a source after its timeout and asks the next one', async () => {
    const health = new SourceHealth();
    const indexer = source('indexer', { hang: true });
    const out = await resolve(entity([indexer, source('direct', { answer: 2 })]), 'v', { env, nowMs: NOW_MS, health });
    expect(out.source).toBe('direct');
    expect(out.attempts[0]).toMatchObject({ source: 'indexer', outcome: 'timeout' });
    expect(health.isOpen('indexer', NOW_MS)).toBe(true);
  });
});

describe('resolve: freshness', () => {
  it('a stale answer is passed over for a fresher source', async () => {
    const health = new SourceHealth();
    const indexer = source('indexer', { answer: 1, asOf: NOW - 7200 });
    const out = await resolve(entity([indexer, source('direct', { answer: 2 })]), 'v', { env, nowMs: NOW_MS, health });
    expect(out).toMatchObject({ data: 2, source: 'direct', stale: false });
    expect(out.attempts[0]).toMatchObject({ source: 'indexer', outcome: 'stale' });
    // Staleness is lag, not death: the circuit stays closed.
    expect(health.isOpen('indexer', NOW_MS)).toBe(false);
  });

  it('shows the stale answer, marked, when nothing fresher answers', async () => {
    const indexer = source('indexer', { answer: 1, asOf: NOW - 7200 });
    const out = await resolve(entity([indexer, source('direct', { fail: 'rpc' })]), 'v', {
      env,
      nowMs: NOW_MS,
      health: new SourceHealth(),
    });
    expect(out).toMatchObject({ data: 1, source: 'indexer', stale: true });
  });

  it('an answer without a time, or an entity without a rule, is never stale', async () => {
    const noTime = source('indexer', { answer: 1, asOf: null });
    expect((await resolve(entity([noTime]), 'v', { env, nowMs: NOW_MS, health: new SourceHealth() })).stale).toBe(
      false,
    );
    const old = source('indexer', { answer: 1, asOf: NOW - 999_999 });
    expect((await resolve(entity([old], null), 'v', { env, nowMs: NOW_MS, health: new SourceHealth() })).source).toBe(
      'indexer',
    );
  });
});

describe('resolve: circuit breaker', () => {
  it('skips a source that failed until its cool-down passes, then tries it again and closes the circuit on an answer', async () => {
    const health = new SourceHealth(30_000);
    const failing = source('indexer', { fail: 'down' });
    const direct = source('direct', { answer: 2 });
    await resolve(entity([failing, direct]), 'first', { env, nowMs: NOW_MS, health });
    expect(health.isOpen('indexer', NOW_MS)).toBe(true);
    // Within the cool-down: not asked at all.
    const skipped = await resolve(entity([failing, direct]), 'second', { env, nowMs: NOW_MS + 10_000, health });
    expect(skipped.attempts[0]).toEqual({ source: 'indexer', outcome: 'open' });
    expect(failing.calls).toEqual(['first']);
    // After it: asked again; a recovered indexer answers and the circuit closes.
    const recovered = source('indexer', { answer: 1 });
    const back = await resolve(entity([recovered, direct]), 'third', { env, nowMs: NOW_MS + 31_000, health });
    expect(back.source).toBe('indexer');
    expect(health.isOpen('indexer', NOW_MS + 31_000)).toBe(false);
    expect(health.failuresOf('indexer')).toBe(0);
  });

  it('doubles the cool-down with each failure in a row, up to the cap', () => {
    const health = new SourceHealth(1_000, 3_000);
    health.failed('indexer', 0);
    expect(health.openUntil('indexer')).toBe(1_000);
    health.failed('indexer', 0);
    expect(health.openUntil('indexer')).toBe(2_000);
    health.failed('indexer', 0);
    expect(health.openUntil('indexer')).toBe(3_000);
    health.failed('indexer', 0);
    expect(health.openUntil('indexer')).toBe(3_000);
  });

  it('probes an open source when every remaining source is open (nothing else to ask)', async () => {
    const health = new SourceHealth(30_000);
    health.failed('indexer', NOW_MS);
    health.failed('direct', NOW_MS);
    const indexer = source('indexer', { answer: 1 });
    const out = await resolve(entity([indexer, source('direct', { answer: 2 })]), 'v', { env, nowMs: NOW_MS, health });
    expect(out.source).toBe('indexer');
    expect(indexer.calls).toEqual(['v']);
  });
});

describe('resolvePage', () => {
  const paged = (chain: PagedSource<string, number>[]): PagedEntity<string, number> => ({
    name: 'depositors',
    chain,
    maxAgeS: 3600,
    timeoutMs: 50,
  });

  it('binds the cursor to the source that gave it and pages on from that source only', async () => {
    const indexer = source('indexer', {
      pages: { first: { rows: [1, 2], next: 'c1' }, c1: { rows: [3], next: null } },
    });
    const direct = source('direct', { pages: { first: { rows: [9], next: null } } });
    const opts = { env, nowMs: NOW_MS, health: new SourceHealth() };
    const first = await resolvePage(paged([indexer, direct]), 'v', null, opts);
    expect(first.rows).toEqual([1, 2]);
    expect(first.nextCursor).toEqual({ source: 'indexer', cursor: 'c1' });
    const second = await resolvePage(paged([indexer, direct]), 'v', first.nextCursor, opts);
    expect(second.rows).toEqual([3]);
    expect(second.nextCursor).toBeNull();
    expect(direct.calls).toEqual([]);
  });

  it('a first page from the direct source has no cursor (one page), and the indexer is skipped while open', async () => {
    const health = new SourceHealth(30_000);
    health.failed('indexer', NOW_MS);
    const indexer = source('indexer', { pages: { first: { rows: [1], next: 'c1' } } });
    const direct = source('direct', { pages: { first: { rows: [9], next: null } } });
    const page = await resolvePage(paged([indexer, direct]), 'v', null, { env, nowMs: NOW_MS, health });
    expect(page).toMatchObject({ rows: [9], source: 'direct', nextCursor: null });
    expect(indexer.calls).toEqual([]);
  });

  it('loses the paging, not the rows of another source, when the bound source dies mid-list', async () => {
    const health = new SourceHealth(30_000);
    const dead = source('indexer', { fail: 'down' });
    const direct = source('direct', { pages: { first: { rows: [9], next: null } } });
    const err = await resolvePage(
      paged([dead, direct]),
      'v',
      { source: 'indexer', cursor: 'c1' },
      {
        env,
        nowMs: NOW_MS,
        health,
      },
    ).catch((e) => e);
    expect(err).toBeInstanceOf(PagingLost);
    expect((err as PagingLost).source).toBe('indexer');
    expect(health.isOpen('indexer', NOW_MS)).toBe(true);
    expect(direct.calls).toEqual([]);
    // A cursor from a source that no longer serves the input is lost the same way.
    const off = source('indexer', { pages: {} }, false);
    await expect(
      resolvePage(paged([off, direct]), 'v', { source: 'indexer', cursor: 'c1' }, { env, nowMs: NOW_MS, health }),
    ).rejects.toBeInstanceOf(PagingLost);
  });
});
