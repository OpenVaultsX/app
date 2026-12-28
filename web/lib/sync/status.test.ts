import { describe, expect, it } from 'vitest';

import { fromQuery, mergeInputs, mergeStates, secondsSince, settled, syncStatus, type SourceState } from './status';

const waiting: SourceState = { answered: false, fetching: true, failed: false, updatedAt: null };
const done = (at: number): SourceState => ({ answered: true, fetching: false, failed: false, updatedAt: at });
const refreshing = (at: number): SourceState => ({ answered: true, fetching: true, failed: false, updatedAt: at });
const brokenRefresh = (at: number): SourceState => ({ answered: true, fetching: false, failed: true, updatedAt: at });
const neverAnswered: SourceState = { answered: false, fetching: false, failed: true, updatedAt: null };

describe('syncStatus', () => {
  it('is syncing with both parts waiting before any answer, and nothing is ready', () => {
    const s = syncStatus({ hyperevm: waiting, hyperliquid: waiting });
    expect(s.phase).toBe('syncing');
    expect(s.parts).toEqual([
      { name: 'hyperevm', state: 'waiting' },
      { name: 'hyperliquid', state: 'waiting' },
    ]);
    expect(s.ready).toEqual({ hyperevm: false, hyperliquid: false, both: false });
    expect(s.syncedAt).toBeNull();
  });

  it('ticks one part off on its first answer; figures from that source may show, mixed ones wait', () => {
    const s = syncStatus({ hyperevm: done(1_000), hyperliquid: waiting });
    expect(s.phase).toBe('syncing');
    expect(s.parts).toEqual([
      { name: 'hyperevm', state: 'done' },
      { name: 'hyperliquid', state: 'waiting' },
    ]);
    expect(s.ready).toEqual({ hyperevm: true, hyperliquid: false, both: false });
    expect(s.syncedAt).toBeNull();
  });

  it('is synced once both answered, at the older of the two answers', () => {
    const s = syncStatus({ hyperevm: done(5_000), hyperliquid: done(3_000) });
    expect(s.phase).toBe('synced');
    expect(s.ready.both).toBe(true);
    expect(s.syncedAt).toBe(3_000);
    expect(s.refreshing).toBe(false);
  });

  it('a running refresh keeps the view synced and ready (no placeholders again)', () => {
    const s = syncStatus({ hyperevm: refreshing(5_000), hyperliquid: done(3_000) });
    expect(s.phase).toBe('synced');
    expect(s.refreshing).toBe(true);
    expect(s.ready.both).toBe(true);
    expect(s.parts.every((p) => p.state === 'done')).toBe(true);
  });

  it('a failed refresh is stale: the last good answer stays ready and the part says retrying', () => {
    const s = syncStatus({ hyperevm: brokenRefresh(5_000), hyperliquid: done(9_000) });
    expect(s.phase).toBe('stale');
    expect(s.ready).toEqual({ hyperevm: true, hyperliquid: true, both: true });
    expect(s.parts).toEqual([
      { name: 'hyperevm', state: 'retrying' },
      { name: 'hyperliquid', state: 'done' },
    ]);
    expect(s.syncedAt).toBe(5_000);
  });

  it('a source that failed before ever answering keeps the view syncing, marked retrying', () => {
    const s = syncStatus({ hyperevm: neverAnswered, hyperliquid: done(1) });
    expect(s.phase).toBe('syncing');
    expect(s.parts[0]).toEqual({ name: 'hyperevm', state: 'retrying' });
    expect(s.ready.hyperevm).toBe(false);
  });

  it('a view that needs one source only has one part and is ready on that source alone', () => {
    const s = syncStatus({ hyperliquid: done(2) });
    expect(s.parts).toEqual([{ name: 'hyperliquid', state: 'done' }]);
    expect(s.phase).toBe('synced');
    expect(s.ready).toEqual({ hyperevm: true, hyperliquid: true, both: true });
  });

  it('an indexer answer makes the status "via indexer" with its timestamp, the parts still ticking', () => {
    const s = syncStatus({ hyperevm: done(10), hyperliquid: waiting, indexer: done(7_000) });
    expect(s.via).toBe('indexer');
    expect(s.syncedAt).toBe(7_000);
    expect(s.phase).toBe('syncing');
    const synced = syncStatus({ hyperevm: done(10), hyperliquid: done(20), indexer: done(7_000) });
    expect(synced.phase).toBe('synced');
    expect(synced.syncedAt).toBe(7_000);
  });

  it('names the data source that answered the page (lib/data): the indexer, the direct reads, or some of each', () => {
    expect(syncStatus({ hyperevm: done(10), hyperliquid: done(20) }).source).toBeNull();
    expect(syncStatus({ hyperevm: done(10), hyperliquid: done(20), via: 'direct' }).source).toBe('direct');
    expect(syncStatus({ hyperevm: done(10), indexer: done(5), via: 'indexer' }).source).toBe('indexer');
    const merged = mergeInputs([
      { hyperevm: done(5), via: 'indexer' },
      { hyperliquid: done(2), via: 'direct' },
    ]);
    expect(merged.via).toBe('mixed');
    expect(mergeInputs([{ via: 'direct' }, { hyperevm: done(1) }]).via).toBe('direct');
    expect(mergeInputs([{ hyperevm: done(1) }]).via).toBeUndefined();
  });

  it('an indexer that is on but silent changes nothing', () => {
    const s = syncStatus({ hyperevm: done(10), hyperliquid: done(20), indexer: waiting });
    expect(s.via).toBeNull();
    expect(s.syncedAt).toBe(10);
    expect(s.phase).toBe('synced');
  });
});

describe('mergeStates / mergeInputs', () => {
  it('several reads of one source answer only when all did, and fail when any did', () => {
    expect(mergeStates([done(5), waiting])).toMatchObject({ answered: false, fetching: true, failed: false });
    expect(mergeStates([done(5), brokenRefresh(9)])).toMatchObject({ answered: true, failed: true, updatedAt: 5 });
    expect(mergeStates([null, undefined])).toBeNull();
  });

  it('a timestamp is only known once every read has one', () => {
    expect(mergeStates([done(5), { ...done(9), updatedAt: null }])?.updatedAt).toBeNull();
  });

  it('merges the reports of several components; a source nobody needs stays out', () => {
    const merged = mergeInputs([{ hyperevm: done(5) }, { hyperevm: waiting, hyperliquid: done(2) }]);
    expect(merged.hyperevm).toMatchObject({ answered: false, fetching: true });
    expect(merged.hyperliquid).toMatchObject({ answered: true });
    expect(merged.indexer).toBeUndefined();
  });
});

describe('fromQuery / settled / secondsSince', () => {
  it('reads a react-query result: data means answered, whatever the current fetch does', () => {
    expect(fromQuery({ data: undefined, isError: false, isFetching: true })).toEqual(waiting);
    expect(fromQuery({ data: [], isError: false, isFetching: false, dataUpdatedAt: 42 })).toEqual(done(42));
    expect(fromQuery({ data: 1, isError: true, isFetching: false, dataUpdatedAt: 42 })).toEqual(brokenRefresh(42));
    expect(fromQuery({ data: undefined, isError: true, isFetching: false })).toEqual(neverAnswered);
  });

  it('a settled flag is a plain answered state', () => {
    expect(settled(true)).toEqual({ answered: true, fetching: false, failed: false, updatedAt: null });
    expect(settled(false, { fetching: true })).toEqual(waiting);
  });

  it('seconds since never go negative', () => {
    expect(secondsSince(10_000, 52_500)).toBe(42);
    expect(secondsSince(60_000, 52_500)).toBe(0);
  });
});
