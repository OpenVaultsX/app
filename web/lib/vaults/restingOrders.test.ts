import { describe, expect, it } from 'vitest';

import { countsUntilReleased, sortTracked, UNSEEN_GRACE_MS, type TrackedOrder } from './restingOrders';

const order = (cloid: string, placedAt: number, seenOpen: boolean): TrackedOrder => ({
  asset: 150,
  cloid,
  placedAt,
  seenOpen,
});

describe('resting orders against the exposure cap', () => {
  it('counts only perp orders that may open and rest', () => {
    expect(countsUntilReleased(150, false, 'Gtc')).toBe(true);
    expect(countsUntilReleased(100_001, false, 'Alo')).toBe(true);
    expect(countsUntilReleased(150, false, 'Ioc')).toBe(false);
    expect(countsUntilReleased(150, true, 'Gtc')).toBe(false);
    expect(countsUntilReleased(10_107, false, 'Gtc')).toBe(false);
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
});
