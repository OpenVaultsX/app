import { describe, expect, it } from 'vitest';

import { factoryConstants } from '@/lib/contracts/generated/constants';
import type { Market } from '@/lib/types/market';
import { createDraftSchema, TradingMode, type CreateDraft } from '@/lib/types/vault';

import {
  changedTerms,
  clipName,
  EMPTY_DRAFT,
  feeSplit,
  firstMissing,
  isDraft,
  majorMarkets,
  outOfRange,
  readAmount,
  RISK_KEYS,
  riskLimits,
  riskOf,
  symbolFrom,
  lockupStop,
  lockupStops,
  termMarks,
  TOP_MARKETS,
  topMarkets,
} from './draft';
import { readLimits, SMALL_BLOCK_PERPS } from './formMath';

const limit = readLimits({
  maxPerformanceFeeBps: 5000,
  maxEntryFeeBps: 100,
  maxCloseFeeBps: 100,
  maxPriceBandBps: 200,
  minLeaderShareBps: 0,
  minSeed: 100_000_000n,
});
const named: CreateDraft = { ...EMPTY_DRAFT, name: 'Night desk', symbol: 'NIGHTDESK', markets: [0, 1] };

describe('a new draft', () => {
  it('needs only a name once the market list is in', () => {
    expect(createDraftSchema.safeParse(named).success).toBe(true);
    expect(firstMissing({ ...EMPTY_DRAFT, markets: [0] }, limit)).toBe('name');
    expect(firstMissing(named, limit)).toBeNull();
  });

  it('starts from the balanced limits and the usual terms', () => {
    expect(riskOf(EMPTY_DRAFT, limit)).toBe('balanced');
    expect(changedTerms(EMPTY_DRAFT, limit)).toEqual([]);
    expect(outOfRange(EMPTY_DRAFT, limit)).toEqual({});
  });
});

describe('isDraft', () => {
  it('takes back what the form kept', () => {
    expect(isDraft(JSON.parse(JSON.stringify(named)))).toBe(true);
  });

  it('refuses a draft of another shape', () => {
    expect(isDraft(null)).toBe(false);
    expect(isDraft({ ...named, seedUsdc: '1000' })).toBe(false);
    expect(isDraft({ ...named, markets: ['BTC'] })).toBe(false);
    expect(isDraft({ ...named, marketList: 'all' })).toBe(false);
    expect(isDraft({ ...named, mode: 2 })).toBe(false);
    expect(isDraft({ ...named, ownMarkets: undefined })).toBe(false);
  });
});

describe('firstMissing', () => {
  it('names one thing at a time, in the order of the screen', () => {
    const bare: CreateDraft = { ...EMPTY_DRAFT, seedUsdc: 10 };
    expect(firstMissing(bare, limit)).toBe('name');
    expect(firstMissing({ ...bare, name: 'Ночь' }, limit)).toBe('symbol');
    expect(firstMissing({ ...bare, name: 'Ночь', symbol: 'NIGHT' }, limit)).toBe('markets');
    expect(firstMissing({ ...bare, name: 'Ночь', symbol: 'NIGHT', markets: [0] }, limit)).toBe('seed');
  });

  it('asks for the address of a key the leader brings', () => {
    const api: CreateDraft = { ...named, mode: TradingMode.Agent, markets: [] };
    expect(firstMissing(api, limit)).toBeNull();
    expect(firstMissing({ ...api, ownKey: true }, limit)).toBe('key');
    expect(firstMissing({ ...api, ownKey: true, initialAgent: '0x12' }, limit)).toBe('key');
    expect(firstMissing({ ...api, ownKey: true, initialAgent: `0x${'a'.repeat(40)}` }, limit)).toBeNull();
  });

  it("follows the platform's own minimum deposit", () => {
    expect(firstMissing(named, { ...limit, seed: 5000 })).toBe('seed');
  });
});

it('moves a kept draft inside limits that changed since', () => {
  const kept: CreateDraft = { ...named, performanceFeePct: 50, minLeaderSharePct: 0, priceBandPct: 2 };
  expect(outOfRange(kept, { ...limit, performance: 30, minShare: 5, band: 1 })).toEqual({
    performanceFeePct: 30,
    minLeaderSharePct: 5,
    priceBandPct: 1,
  });
});

describe('name and symbol', () => {
  it('takes the symbol from whole words of the name', () => {
    expect(symbolFrom('Night desk')).toBe('NIGHTDESK');
    expect(symbolFrom("Bob's Delta Neutral")).toBe('BOBSDELTA');
    expect(symbolFrom('Counterpartyrisk')).toBe('COUNTERPARTY');
    expect(symbolFrom('Café 24/7')).toBe('CAFE247');
    expect(symbolFrom('Ночь')).toBe('');
  });

  it('cuts a name to 48 bytes between characters', () => {
    expect(clipName('a'.repeat(60))).toHaveLength(48);
    expect(clipName('Ж'.repeat(30))).toBe('Ж'.repeat(24));
    expect(clipName(`${'a'.repeat(46)}🙂`)).toBe('a'.repeat(46));
  });
});

it('reads amounts as people type them', () => {
  expect(readAmount('1000')).toBe(1000);
  expect(readAmount('1,000')).toBe(1000);
  expect(readAmount('1 000.5')).toBe(1000.5);
  expect(readAmount('1,250,000.25')).toBe(1_250_000.25);
  expect(readAmount('1,250,000')).toBe(1_250_000);
  // A decimal comma.
  expect(readAmount('1000,5')).toBe(1000.5);
  expect(readAmount('100,50')).toBe(100.5);
  expect(readAmount('1.250,75')).toBe(1250.75);
  expect(readAmount('250.')).toBe(250);
  expect(readAmount('.5')).toBe(0.5);
  expect(readAmount('')).toBe(0);
  expect(readAmount('abc')).toBe(0);
  // Only what viem can turn into token units.
  expect(readAmount('0.0000001')).toBe(0);
  expect(readAmount('9'.repeat(30))).toBe(1e12);
});

describe('ready-made market lists', () => {
  const perp = (asset: number, coin: string, dex?: string): Market => ({
    kind: 'perp',
    asset,
    coin,
    label: `${coin}-PERP`,
    szDecimals: 2,
    dex,
  });
  const many = Array.from({ length: 50 }, (_, i) => perp(i + 10, `C${i}`));

  it('lists the most traded perps, as many as a normal block holds', () => {
    const stats = new Map(many.map((m, i) => [m.coin, { dayVolume: i }]));
    const top = topMarkets([...many, perp(110_000, 'xyz:GOLD', 'xyz')], stats);
    expect(top).toHaveLength(TOP_MARKETS);
    expect(TOP_MARKETS).toBeLessThan(SMALL_BLOCK_PERPS);
    expect(top[0]).toBe(59);
    expect(top).not.toContain(110_000);
  });

  it('finds the majors wherever the exchange lists them', () => {
    const markets = [perp(5, 'SOL'), perp(0, 'BTC'), perp(159, 'HYPE'), perp(1, 'ETH'), perp(7, 'DOGE')];
    expect(majorMarkets(markets)).toEqual([0, 1, 5, 159]);
  });
});

describe('limits', () => {
  it('recognises a ready-made set and an own mix', () => {
    for (const risk of RISK_KEYS) expect(riskOf({ ...named, ...riskLimits(risk, limit) }, limit)).toBe(risk);
    expect(riskOf({ ...named, maxExposureX: 7 }, limit)).toBeNull();
  });

  it("keeps a ready-made set inside the platform's price band", () => {
    const tight = { ...limit, band: 0.5 };
    expect(riskLimits('bold', tight).priceBandPct).toBe(0.5);
    expect(riskOf({ ...named, ...riskLimits('bold', tight) }, tight)).toBe('bold');
  });
});

describe('terms', () => {
  it('names the ends of what the platform allows and the usual values between them', () => {
    expect(termMarks('lockupHours', limit)).toEqual([0, 1, 6, 24, 168]);
    expect(termMarks('minLeaderSharePct', limit)).toEqual([0, 10, 25, 50, 90]);
    // Too close to an end to be read.
    expect(termMarks('minLeaderSharePct', { ...limit, minShare: 7 })).toEqual([7, 25, 50, 90]);
    expect(termMarks('entryFeePct', { ...limit, entry: 0.1 })).toEqual([0, 0.1]);
  });

  it('offers a lock-up from an hour to the contract’s 7 days, in hours and days', () => {
    const stops = lockupStops(limit);
    expect(stops[0]).toBe(0);
    expect(stops).toContain(1);
    expect(stops).toContain(6);
    expect(stops.at(-1)).toBe(Number(factoryConstants.MAX_LOCKUP) / 3600);
    expect([...stops].sort((a, b) => a - b)).toEqual(stops);
    // A kept draft between two stops stands at the nearer one.
    expect(stops[lockupStop(stops, 5)]).toBe(6);
    expect(stops[lockupStop(stops, 24)]).toBe(24);
  });

  it("does not count the platform's floor as a change", () => {
    const floor = { ...limit, minShare: 5 };
    expect(changedTerms({ ...named, minLeaderSharePct: 5 }, floor)).toEqual([]);
    expect(changedTerms({ ...named, minLeaderSharePct: 10, lockupHours: 24 }, floor)).toEqual([
      'minLeaderSharePct',
      'lockupHours',
    ]);
  });

  it("splits a depositor's profit between them, the leader and the platform", () => {
    expect(feeSplit(20, 0.05)).toEqual({ depositor: 800, leader: 190, platform: 10 });
    expect(feeSplit(0, 0.05)).toEqual({ depositor: 1000, leader: 0, platform: 0 });
  });
});
