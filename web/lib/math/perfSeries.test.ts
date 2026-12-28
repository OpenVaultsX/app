import { describe, expect, it } from 'vitest';

import alpha032 from '@/lib/vaults/__fixtures__/alpha-032.vaultDetails.json';
import winwin from '@/lib/vaults/__fixtures__/winwin.vaultDetails.json';
import { hyperliquidDetailFigures, type HyperliquidDetailsInput } from '@/lib/vaults/adapters/hyperliquid';

import type { HistoryPoint } from './series.ts';
import {
  CHART_PERIODS,
  changeOf,
  ratioOf,
  seriesFromHistory,
  seriesFromPortfolio,
  withZeroCrossings,
  type ChartPeriod,
} from './perfSeries.ts';

const DAY = 86_400;

describe('withZeroCrossings', () => {
  it('inserts the crossing point between a gain and a loss', () => {
    const out = withZeroCrossings([
      { time: 0, value: 10 },
      { time: 10, value: -30 },
      { time: 20, value: -10 },
      { time: 30, value: 10 },
    ]);
    expect(out).toEqual([
      { time: 0, value: 10 },
      { time: 2.5, value: 0 },
      { time: 10, value: -30 },
      { time: 20, value: -10 },
      { time: 25, value: 0 },
      { time: 30, value: 10 },
    ]);
  });

  it('leaves a line that only touches zero alone', () => {
    const line = [
      { time: 0, value: 0 },
      { time: 1, value: 5 },
      { time: 2, value: 0 },
    ];
    expect(withZeroCrossings(line)).toEqual(line);
  });
});

describe('seriesFromHistory (our vaults)', () => {
  const points: HistoryPoint[] = [
    { time: 0, sharePrice: 1, nav: 1000, earned: 0 },
    { time: 20 * DAY, sharePrice: 1.1, nav: 3000, earned: 100 },
    { time: 40 * DAY, sharePrice: 1.21, nav: 3300, earned: 400 },
  ];

  it('starts the PnL at $0 at the period edge and keeps nav and share price', () => {
    // The 30-day window opens at day 10 with the value the vault had then (day 0's).
    const month = seriesFromHistory(points, 'month');
    expect(month.pnl.map((p) => p.time)).toEqual([10 * DAY, 20 * DAY, 40 * DAY]);
    expect(month.pnl.map((p) => p.value)).toEqual([0, 100, 400]);
    expect(month.value.map((p) => p.value)).toEqual([1000, 3000, 3300]);
    expect(ratioOf(month.index)).toBeCloseTo(0.21);
    expect(seriesFromHistory(points, 'week').pnl.map((p) => p.value)).toEqual([0, 300]);
    expect(changeOf(seriesFromHistory(points, 'allTime').pnl)).toBe(400);
  });
});

// vaultDetails read from mainnet on 2026-12-27 (Winwin 0xa7f1…c8e, alpha-032 0x7d97…6e7ef), trimmed to the periods the
// page reads. The PnL cells must equal Hyperliquid's own pnlHistory: last minus first of each period.
const cases: [string, HyperliquidDetailsInput, Partial<Record<ChartPeriod, number>>, number][] = [
  [
    'Winwin',
    winwin as unknown as HyperliquidDetailsInput,
    { day: 1825.169836, week: -3152.970005, month: 50486.097997, allTime: -187807.796701 },
    207593.593299,
  ],
  [
    'alpha-032',
    alpha032 as unknown as HyperliquidDetailsInput,
    { week: 8147.554027, month: 49503.209258, allTime: -95933.267082 },
    277467.052918,
  ],
];

describe.each(cases)('seriesFromPortfolio (%s)', (_name, details, pnl, accountValue) => {
  const index = hyperliquidDetailFigures(details).history;
  const of = (period: ChartPeriod) => seriesFromPortfolio(details.portfolio, index, period);

  it('gives each period’s PnL as Hyperliquid reports it, starting at $0', () => {
    for (const [period, usd] of Object.entries(pnl) as [ChartPeriod, number][]) {
      const s = of(period);
      expect(s.pnl[0].value).toBe(0);
      expect(changeOf(s.pnl)).toBeCloseTo(usd, 4);
    }
  });

  it('charts the account value straight from accountValueHistory', () => {
    expect(of('month').value.at(-1)!.value).toBeCloseTo(accountValue, 4);
  });

  it('cuts the return index to the period', () => {
    const month = of('month').index;
    const last = month.at(-1)!.time;
    expect(last - month[0].time).toBeLessThanOrEqual(30 * DAY);
    expect(of('allTime').index).toEqual(index);
  });

  it('gives empty series for a period vaultDetails left out', () => {
    expect(CHART_PERIODS).toContain('day');
    if (!pnl.day) expect(of('day').pnl).toEqual([]);
  });
});

describe('Winwin 30-day figures', () => {
  // Cross-checked against an independent stitch of the live answer: +$50,486 PnL, +32.5% time-weighted return.
  const details = winwin as unknown as HyperliquidDetailsInput;
  const s = seriesFromPortfolio(details.portfolio, hyperliquidDetailFigures(details).history, 'month');

  it('matches the live API', () => {
    expect(changeOf(s.pnl)).toBeCloseTo(50486.1, 1);
    expect(ratioOf(s.index)).toBeCloseTo(0.325, 3);
  });
});
