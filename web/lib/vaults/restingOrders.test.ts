import { describe, expect, it } from 'vitest';

import {
  countsUntilReleased,
  freshCloid,
  RELEASE_BLOCKS,
  RELEASE_SECONDS,
  secondsUntilRelease,
  sortTracked,
  UNSEEN_GRACE_MS,
  type TrackedOrder,
} from './restingOrders';

const order = (cloid: string, placedAt: number, seenOpen: boolean, cancelSent = false): TrackedOrder => ({
  asset: 150,
  cloid,
  placedAt,
  seenOpen,
  cancelSent,
});

describe('resting orders the vault counts', () => {
  it('counts resting perp orders that may open and resting spot buys', () => {
    expect(countsUntilReleased(150, false, 'Gtc', true)).toBe(true);
    expect(countsUntilReleased(100_001, false, 'Alo', false)).toBe(true);
    expect(countsUntilReleased(150, false, 'Ioc', true)).toBe(false);
    expect(countsUntilReleased(150, true, 'Gtc', false)).toBe(false);
    expect(countsUntilReleased(10_107, false, 'Gtc', true)).toBe(true);
    expect(countsUntilReleased(10_107, false, 'Gtc', false)).toBe(false);
    expect(countsUntilReleased(10_107, false, 'Ioc', true)).toBe(false);
  });

  it('releases an order once it has left the book, never one that has not shown yet', () => {
    const now = 1_000_000;
    const { keep, release } = sortTracked(
      [order('1', now - 5_000, false), order('2', now - 5_000, true), order('3', now - 5_000, false)],
      new Set(['3']),
      now,
    );
    expect(release.map((o) => o.cloid)).toEqual(['2']);
    expect(keep.map((o) => [o.cloid, o.seenOpen])).toEqual([
      ['1', false],
      ['3', true],
    ]);
  });

  it('releases an order that never showed within the grace period', () => {
    const now = 1_000_000;
    const { release } = sortTracked([order('1', now - UNSEEN_GRACE_MS - 1, false)], new Set(), now);
    expect(release).toHaveLength(1);
  });

  it('keeps a cancelled order due a release even while the book still shows it', () => {
    const now = 1_000_000;
    const { keep, release } = sortTracked([order('1', now - 1_000, true, true)], new Set(['1']), now);
    expect(keep).toHaveLength(0);
    expect(release.map((o) => o.cloid)).toEqual(['1']);
  });
});

describe('release floors', () => {
  const placed = { blockNumber: 1_000, timestamp: 50_000 };

  it('waits for both the block floor and the time floor', () => {
    expect(secondsUntilRelease(placed, placed)).toBe(Math.max(RELEASE_SECONDS, RELEASE_BLOCKS));
    // Time passed, blocks not: the blocks decide.
    expect(
      secondsUntilRelease(placed, { blockNumber: 1_000 + RELEASE_BLOCKS - 4, timestamp: 50_000 + RELEASE_SECONDS }),
    ).toBe(4);
    // Blocks passed, time not: the clock decides.
    expect(
      secondsUntilRelease(placed, { blockNumber: 1_000 + RELEASE_BLOCKS, timestamp: 50_000 + RELEASE_SECONDS - 7 }),
    ).toBe(7);
  });

  it('is zero once both floors have passed', () => {
    expect(
      secondsUntilRelease(placed, { blockNumber: 1_000 + RELEASE_BLOCKS, timestamp: 50_000 + RELEASE_SECONDS }),
    ).toBe(0);
    expect(secondsUntilRelease(placed, { blockNumber: 9_999, timestamp: 99_999 })).toBe(0);
  });
});

describe('client ids', () => {
  it('never returns zero or an id used before', () => {
    const draws = [new Uint8Array(16), new Uint8Array(16).fill(1), new Uint8Array(16).fill(2)];
    const used = new Set([BigInt(`0x${'01'.repeat(16)}`).toString()]);
    let i = 0;
    expect(freshCloid(used, () => draws[i++])).toBe(BigInt(`0x${'02'.repeat(16)}`));
    expect(i).toBe(3);
  });
});
