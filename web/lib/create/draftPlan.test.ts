import { describe, expect, it } from 'vitest';

import { SMALL_BLOCK_GAS } from '@/lib/config/constants';
import { hip3Asset, spotAsset } from '@/lib/types/market';

import {
  batchesLeft,
  batchMarkets,
  listingLimit,
  packCalls,
  planGas,
  planTransactions,
  remainingMarkets,
  splitMarkets,
  START_GAS,
  startLimit,
  withoutMarket,
} from './draftPlan';
import { creationGas } from './formMath';

const perps = (count: number, from = 0) => Array.from({ length: count }, (_, i) => from + i);
const spots = (count: number, from = 0) => Array.from({ length: count }, (_, i) => spotAsset(from + i));
const hip3 = (count: number, dexes = 1) => Array.from({ length: count }, (_, i) => hip3Asset(1 + (i % dexes), i));

/** Every validator perp, 40 spot pairs and 60 HIP-3 perps on 4 dexes, mixed: longer than any one block holds. */
const LONG = [...perps(120), ...spots(40), ...hip3(60, 4)].sort((a, b) => (a % 7) - (b % 7) || a - b);

describe('splitMarkets', () => {
  it('sends a short list with the creation alone', () => {
    for (const list of [perps(1), perps(20), [...perps(5), ...spots(3), ...hip3(4, 2)]]) {
      const plan = splitMarkets(list);
      expect(plan).toEqual({ create: list, batches: [] });
      expect(planTransactions(plan)).toBe(2);
    }
  });

  it('fits the creation and every batch in a small block with the 30% margin', () => {
    for (const referral of [false, true]) {
      const plan = splitMarkets(LONG, referral);
      expect(creationGas(plan.create, referral).limit).toBeLessThanOrEqual(SMALL_BLOCK_GAS);
      expect(plan.batches.length).toBeGreaterThan(1);
      for (const batch of plan.batches) expect(listingLimit(batch)).toBeLessThanOrEqual(SMALL_BLOCK_GAS);
    }
  });

  it('takes the most that fits in each transaction', () => {
    const plan = splitMarkets(LONG);
    const [next] = LONG.slice(plan.create.length);
    expect(creationGas([...plan.create, next]).limit).toBeGreaterThan(SMALL_BLOCK_GAS);
    plan.batches.slice(0, -1).forEach((batch, i) => {
      const after = plan.batches[i + 1][0];
      expect(listingLimit([...batch, after])).toBeGreaterThan(SMALL_BLOCK_GAS);
    });
  });

  it('keeps the chosen order and every market once', () => {
    const plan = splitMarkets([...LONG, ...LONG.slice(0, 10)]);
    expect([...plan.create, ...plan.batches.flat()]).toEqual(LONG);
  });

  it('fits the contract test’s largest batches (50 perps, 24 spot pairs, 40 HIP-3 perps on 5 dexes)', () => {
    expect(batchMarkets(perps(50))).toHaveLength(1);
    expect(batchMarkets(spots(24))).toHaveLength(1);
    expect(batchMarkets(hip3(40, 5))).toHaveLength(1);
  });

  it('adds up the gas of the whole plan, the start included', () => {
    const plan = splitMarkets(LONG);
    const sum = planGas(plan);
    expect(sum).toBeGreaterThan(START_GAS * BigInt(planTransactions(plan) - 1));
    expect(planGas({ create: [0], batches: [] })).toBeLessThan(SMALL_BLOCK_GAS);
  });
});

describe('what is left of a draft, from the chain', () => {
  const plan = { create: perps(3), batches: [perps(3, 3), [...perps(2, 6), spotAsset(1)], [spotAsset(2)]] };
  const chosen = [...plan.create, ...plan.batches.flat()];

  it('is the chosen list minus what the vault lists, in order', () => {
    expect(remainingMarkets(chosen, plan.create)).toEqual(plan.batches.flat());
    expect(remainingMarkets(chosen, new Set(chosen))).toEqual([]);
    // Listed in another order, or with markets that were not chosen: only the chosen ones count.
    expect(remainingMarkets(chosen, [spotAsset(2), 99, ...plan.create].reverse())).toEqual([
      ...perps(3, 3),
      ...perps(2, 6),
      spotAsset(1),
    ]);
  });

  it('keeps each batch with only its markets not listed yet, and its place', () => {
    expect(batchesLeft(plan.batches, plan.create)).toEqual(plan.batches.map((markets, index) => ({ index, markets })));
    // The first batch went through, the second in part (a bundle stopped halfway).
    expect(batchesLeft(plan.batches, [...plan.create, ...perps(3, 3), 6])).toEqual([
      { index: 1, markets: [7, spotAsset(1)] },
      { index: 2, markets: [spotAsset(2)] },
    ]);
    expect(batchesLeft(plan.batches, chosen)).toEqual([]);
  });

  it('drops a market the platform delisted, and a batch left empty', () => {
    expect(withoutMarket(plan.batches, spotAsset(2))).toEqual(plan.batches.slice(0, 2));
    expect(withoutMarket(plan.batches, 7)).toEqual([perps(3, 3), [6, spotAsset(1)], [spotAsset(2)]]);
  });
});

describe('packCalls', () => {
  it('bundles calls whose limits together fit a small block, in order', () => {
    const full = { limit: listingLimit(batchMarkets(perps(200))[0]), call: 'a' };
    const small = { limit: listingLimit(perps(2)), call: 'b' };
    const start = { limit: startLimit, call: 'start' };
    expect(packCalls([full, small, start])).toEqual([['a'], ['b', 'start']]);
    expect(packCalls([small, start])).toEqual([['b', 'start']]);
    expect(packCalls([full, full])).toEqual([['a'], ['a']]);
    expect(packCalls([])).toEqual([]);
  });
});
