import { describe, expect, it } from 'vitest';

import { changeOf, ratioOf } from '@/lib/math/perfSeries';
import { portfolioWindows, type PortfolioPeriod } from '@/lib/math/portfolio';

import ours from '@/lib/vaults/__fixtures__/ours.portfolio.json';
import winwinPortfolio from '@/lib/vaults/__fixtures__/winwin.portfolio.json';
import winwin from '@/lib/vaults/__fixtures__/winwin.vaultDetails.json';
import { pnlIndex } from '@/lib/math/portfolio';
import { returnOver } from '@/lib/math/returns';
import { DAY, MONTH } from '@/lib/math/thresholds';

import { hyperliquidDetailFigures, type HyperliquidDetailsInput } from '@/lib/vaults/hyperliquid';
import { returnFigures } from './stats';

import { enrichDetail } from '../apply';
import { hyperliquidDetail, ourDetail, type OurDetailInput } from './detail';

// `portfolio{user}` of a vault read on 2026-12-27, ~45 minutes after creation: every window has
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
  referral: { enabled: true, loading: false, status: 'notSet' },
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

describe('an API vault (our first vault)', () => {
  const detail = ourDetail('api', input());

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

  it('reports the referral code missing (live: referredBy null), or not applicable when Hyperliquid left N/A', () => {
    expect(detail.leader).toEqual({ referral: { status: 'missing' } });
    expect(
      ourDetail('api', input({ referral: { enabled: true, loading: false, status: 'notApplicable' } })).leader,
    ).toEqual({
      referral: { status: 'notApplicable' },
    });
    expect(ourDetail('public', input()).leader).toBeNull();
  });

  it('never turns failures into an empty history', () => {
    const failed = ourDetail('api', input({ portfolio: { status: 'error' }, samples: undefined, samplesFailed: true }));
    expect(failed.series.status).toBe('error');
    expect(failed.gaps).toMatchObject({ series: 'unavailable', sharePrice: 'unavailable' });
    // Portfolio down but the share price read: the price line alone, status ready.
    const priceOnly = ourDetail('api', input({ portfolio: { status: 'error' } }));
    expect(priceOnly.series.status).toBe('ready');
    expect(priceOnly.series.byPeriod.allTime.price).toHaveLength(2);
    const partial = ourDetail('api', input({ samples: { ...samples, failed: 3 } }));
    expect(partial.series.priceSamples).toEqual({ asked: 24, failed: 3 });
  });

  it('uses the share-price samples where there is no portfolio', () => {
    const local = ourDetail('public', input({ portfolio: undefined }));
    expect(local.series.source).toBe('chain-samples');
    expect(local.series.byPeriod.allTime.price).toHaveLength(1);
  });
});

describe('a Hyperliquid vault (Winwin)', () => {
  const details = winwin as unknown as HyperliquidDetailsInput;
  const figures = hyperliquidDetailFigures(details);
  const detail = hyperliquidDetail({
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
    const asOurs = returnFigures([], { status: 'ready', raw: details.portfolio }).month;
    expect(asOurs).toBeCloseTo(hl!, 12);
    expect(hl).toBeCloseTo(returnOver(pnlIndex(details.portfolio), { windowS: MONTH })!, 12);
  });

  it('dates our vault from its first funded point, not from the padding', () => {
    const r = returnFigures([], { status: 'ready', raw });
    expect(r.createdAt).toBe(1_798_333_154);
    expect(r.sinceLaunch).toBeCloseTo(-0.005682353, 8);
  });
});

describe('record line (lib/data)', () => {
  it('leaves the detail alone without an exact line and takes the line when there is one', () => {
    const detail = ourDetail('api', input());
    expect(enrichDetail(detail, null)).toBe(detail);
    const indexed = enrichDetail(detail, [
      { time: 1_798_333_164, value: 1 },
      { time: 1_798_335_000, value: 0.995 },
      { time: NOW, value: 0.9943 },
    ]);
    expect(indexed.series.byPeriod.allTime.price).toHaveLength(3);
    expect(indexed.series.priceSamples).toBeNull();
  });
});

// A vault five days old, as `portfolio{user}` answered on 2027-01-01 for 0x8ec3…d498: the all-time window opens with a
// zero an hour before the seed; the week and month windows open with one zero at their own start (7 and 30 days back).
describe('a record shorter than the period', () => {
  const H = 3_600_000;
  const born = 1_798_332_960_000; // the all-time window's first point (ms)
  const end = born + 5 * DAY * 1000;
  const funded = (from: number): [number, string][] => [
    [from, '0.0'],
    [born + H, '1000.0'],
    [born + 2 * DAY * 1000, '950.0'],
    [end, '1700.0'],
  ];
  const pnl = (from: number): [number, string][] => [
    [from, '0.0'],
    [born + H, '0.0'],
    [born + 2 * DAY * 1000, '-50.0'],
    [end, '700.0'],
  ];
  const window = (from: number): PortfolioPeriod => ({ accountValueHistory: funded(from), pnlHistory: pnl(from) });
  const young: [string, PortfolioPeriod][] = [
    [
      'perpDay',
      {
        accountValueHistory: [
          [end - DAY * 1000, '1500.0'],
          [end, '1700.0'],
        ],
        pnlHistory: [
          [end - DAY * 1000, '0.0'],
          [end, '200.0'],
        ],
      },
    ],
    ['perpWeek', window(end - 7 * DAY * 1000)],
    ['perpMonth', window(end - 30 * DAY * 1000)],
    ['perpAllTime', window(born)],
  ];
  const detail = ourDetail(
    'api',
    input({ portfolio: { status: 'ready', raw: young }, samples: undefined, sharePriceNow: null, now: end / 1000 }),
  );
  const { byPeriod } = detail.series;

  it('starts the 30-day and 7-day lines at the first point of the vault, not at the start of the period', () => {
    for (const period of ['week', 'month', 'allTime'] as const) {
      expect(byPeriod[period].pnl[0].time).toBe(born / 1000);
      expect(byPeriod[period].value[0].time).toBe(born / 1000);
      expect(byPeriod[period].index[0].time).toBe(born / 1000);
      expect(changeOf(byPeriod[period].pnl)).toBe(700);
    }
    // The month's lines are the all-time ones: the same record, no flat $0 before it.
    expect(byPeriod.month.pnl).toEqual(byPeriod.allTime.pnl);
  });

  it('leaves a window that starts after the account alone', () => {
    const { windows } = portfolioWindows(young);
    expect(windows.day!.accountValueHistory[0][0]).toBe(end - DAY * 1000);
    expect(windows.day!.pnlHistory).toHaveLength(2);
  });

  it('keeps two points of a daily share-price line over 24 hours', () => {
    const daily = Array.from({ length: 6 }, (_, i) => ({ time: born / 1000 + i * DAY + 1800, value: 1 + i / 10 }));
    const day = enrichDetail(detail, daily).series.byPeriod.day.price!;
    expect(day.length).toBeGreaterThanOrEqual(2);
    expect(day.at(-1)).toEqual(daily.at(-1));
    expect(day[0].time).toBe(end / 1000 - DAY);
  });
});
