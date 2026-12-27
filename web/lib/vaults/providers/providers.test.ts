import { describe, expect, it } from 'vitest';

import { changeOf, ratioOf } from '@/lib/performance/perfSeries';
import { historyFromPortfolio, portfolioWindows, type PortfolioPeriod } from '@/lib/performance/portfolio';

import ours from '../__fixtures__/ours.portfolio.json';
import winwinPortfolio from '../__fixtures__/winwin.portfolio.json';
import winwin from '../__fixtures__/winwin.vaultDetails.json';
import { hyperliquidDetailFigures, monthReturn, type HyperliquidDetailsInput } from '../adapters/hyperliquid';
import { returnFigures } from '../adapters/ours';
import { apiProvider, enrichDetail, hyperliquidProvider, publicProvider } from './index';
import type { OurDetailInput } from './types';

// `portfolio{user}` of our first vault 0x8EC3…d498 read on 2026-12-27, ~45 minutes after creation: every window has
// four points, two of them zeros from before the seed; the plain windows count 0.0356 HYPE of gas at USD value
// (1002.46), the perp ones do not (1000.0 → 994.317647, PnL −5.682353).
const raw = ours as [string, PortfolioPeriod][];
const NOW = 1_798_336_000;
const samples = {
  points: [{ time: 1_798_333_164, sharePrice: 1, nav: 1000, earned: 0 }],
  asked: 24,
  failed: 0,
};
const input = (over: Partial<OurDetailInput> = {}): OurDetailInput => ({
  portfolio: { status: 'ready', raw },
  samples,
  samplesFailed: false,
  sharePriceNow: 0.994317,
  now: NOW,
  account: null,
  referral: { enabled: true, loading: false, code: null },
  ...over,
});

describe('portfolio windows', () => {
  it('prefers the perp windows and drops the padding before the seed, keeping the last zero', () => {
    const { windows, scope } = portfolioWindows(raw);
    expect(scope).toBe('perp');
    expect(windows.allTime!.accountValueHistory.map(([, v]) => v)).toEqual(['0.0', '1000.0', '994.317647']);
    // The day window starts at the vault's creation, not 24 hours before it.
    expect(windows.day!.accountValueHistory[0][0]).toBe(1_798_333_154_389);
  });

  it('falls back to the plain windows when an answer has no perp ones', () => {
    const { windows, scope } = portfolioWindows(raw.filter(([name]) => !name.startsWith('perp')));
    expect(scope).toBe('all');
    expect(windows.allTime!.accountValueHistory.at(-1)![1]).toBe('996.78069');
  });
});

describe('API vault provider (our first vault)', () => {
  const detail = apiProvider.detail(input());

  it('charts PnL and account value from the perp portfolio, not from chain samples', () => {
    expect(detail.kind).toBe('api');
    expect(detail.series.source).toBe('portfolio');
    expect(detail.series.scope).toBe('perp');
    const all = detail.series.byPeriod.allTime;
    expect(changeOf(all.pnl)).toBeCloseTo(-5.682353, 6);
    expect(all.value.at(-1)!.value).toBeCloseTo(994.317647, 6);
    expect(ratioOf(all.index)).toBeCloseTo(-5.682353 / 1000, 6);
    // 24H has the same points: the vault is younger than a day.
    expect(changeOf(detail.series.byPeriod.day.pnl)).toBeCloseTo(-5.682353, 6);
  });

  it('adds the contract share price as its own line, the price now last', () => {
    expect(detail.series.byPeriod.allTime.price).toEqual([
      { time: 1_798_333_164, value: 1 },
      { time: NOW, value: 0.994317 },
    ]);
  });

  it('reports the referral code missing (live: referredBy null)', () => {
    expect(detail.leader).toEqual({ referral: { status: 'missing' } });
    expect(publicProvider.detail(input()).leader).toBeNull();
  });

  it('never turns failures into an empty history', () => {
    const failed = apiProvider.detail(
      input({ portfolio: { status: 'error' }, samples: undefined, samplesFailed: true }),
    );
    expect(failed.series.status).toBe('error');
    expect(failed.gaps).toMatchObject({ series: 'unavailable', sharePrice: 'unavailable' });
    // Portfolio down but the share price read: the price line alone, status ready.
    const priceOnly = apiProvider.detail(input({ portfolio: { status: 'error' } }));
    expect(priceOnly.series.status).toBe('ready');
    expect(priceOnly.series.byPeriod.allTime.price).toHaveLength(2);
    const partial = apiProvider.detail(input({ samples: { ...samples, failed: 3 } }));
    expect(partial.series.priceSamples).toEqual({ asked: 24, failed: 3 });
  });

  it('uses the share-price samples where there is no Hyperliquid account (devnet)', () => {
    const local = publicProvider.detail(input({ portfolio: undefined }));
    expect(local.series.source).toBe('chain-samples');
    expect(local.series.byPeriod.allTime.price).toHaveLength(1);
  });
});

describe('Hyperliquid provider (Winwin)', () => {
  const details = winwin as unknown as HyperliquidDetailsInput;
  const figures = hyperliquidDetailFigures(details);
  const detail = hyperliquidProvider.detail({
    portfolio: details.portfolio,
    index: figures.history,
    failed: false,
    account: null,
  });

  it('charts vaultDetails’ portfolio with no share price', () => {
    expect(detail.series.source).toBe('portfolio');
    expect(changeOf(detail.series.byPeriod.month.pnl)).toBeCloseTo(50486.1, 1);
    expect(detail.series.byPeriod.month.price).toBeUndefined();
  });

  it('reads the same series from portfolio{user} perp windows as from vaultDetails (live)', () => {
    const { windows, scope } = portfolioWindows(winwinPortfolio as [string, PortfolioPeriod][]);
    expect(scope).toBe('perp');
    expect(windows.month!.pnlHistory.length).toBe(45);
    expect(windows.allTime!.pnlHistory.length).toBe(82);
  });
});

describe('one return definition for both kinds', () => {
  it('gives the same 30-day return from the same portfolio whichever adapter reads it', () => {
    const details = winwin as unknown as HyperliquidDetailsInput;
    const hl = hyperliquidDetailFigures(details).month;
    const asOurs = returnFigures([], { status: 'ready', raw: details.portfolio }, NOW).month;
    expect(asOurs).toBeCloseTo(hl!, 12);
    const { windows } = portfolioWindows(details.portfolio);
    expect(hl).toBeCloseTo(monthReturn(historyFromPortfolio(windows))!, 12);
  });

  it('dates our vault from its first funded point, not from the padding', () => {
    const r = returnFigures([], { status: 'ready', raw }, NOW);
    expect(r.createdAt).toBe(1_798_333_154);
    expect(r.sinceLaunch).toBeCloseTo(-0.005682353, 8);
  });
});

describe('indexer seam', () => {
  it('leaves the detail alone without an answer and takes its share price when there is one', () => {
    const detail = apiProvider.detail(input());
    expect(enrichDetail(detail, null)).toBe(detail);
    const indexed = enrichDetail(detail, {
      sharePrice: [
        { time: 1_798_333_164, value: 1 },
        { time: 1_798_335_000, value: 0.995 },
        { time: NOW, value: 0.9943 },
      ],
    });
    expect(indexed.series.byPeriod.allTime.price).toHaveLength(3);
    expect(indexed.series.priceSamples).toBeNull();
  });
});
