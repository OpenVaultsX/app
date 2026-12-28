import { describe, expect, it } from 'vitest';

import { parseClearinghouse } from './account.ts';
import { leverage, maintenanceMargin, marginOf, marginUsage, positionsSummary, remark } from './exposure.ts';
import { bpsOfFraction, feeSharesValue, leaderCommissionPaid } from './fees.ts';
import { lineFigures, vaultScores } from './figures.ts';
import { holdingsDayChange, holdingsSeries, holdingsValueAt } from './holdings.ts';
import { cumulativeEarned, earnedOver } from './pnl.ts';
import {
  lastAccountValue,
  pnlIndex,
  portfolioSeries,
  portfolioWindows,
  trimLeadingEmpty,
  windowFigures,
} from './portfolio.ts';
import { ageDays, hasRecord } from './record.ts';
import { riskLevel } from './risk.ts';
import { bucketed, pointAt, thin, toPoints, valueAt, windowed } from './series.ts';
import { leaderStake, stakeOfValue } from './stake.ts';
import { DAY, HOUR, MONTH } from './thresholds.ts';
import { nativeTvl, parentTvl } from './tvl.ts';
import { priceOrNull, priceToNumber, sharesToNumber, sharesValue, usdcOrNull, usdcToNumber } from './units.ts';

describe('units', () => {
  it('reads chain integers in both packages’ spellings', () => {
    expect(usdcToNumber(1_500_000n)).toBe(1.5);
    expect(usdcToNumber('1500000')).toBe(1.5);
    expect(sharesToNumber(2n * 10n ** 18n)).toBe(2);
    expect(priceToNumber('1250000000000000000')).toBe(1.25);
    expect(usdcOrNull(null)).toBeNull();
    expect(priceOrNull(undefined)).toBeNull();
    // 3 shares at 1.25 USDC: 3e18 × 1.25e18 / 1e30 = 3.75e6.
    expect(sharesValue(3n * 10n ** 18n, 1_250_000_000_000_000_000n)).toBe(3_750_000n);
  });
});

describe('series', () => {
  const points = [
    { time: 0, value: 1 },
    { time: 10, value: 2 },
    { time: 20, value: 3 },
  ];
  it('finds the point in force at a time', () => {
    expect(pointAt(points, 15)?.value).toBe(2);
    expect(pointAt(points, 10)?.value).toBe(2);
    expect(pointAt(points, -1)).toBeNull();
    expect(valueAt(points, -1)).toBe(1);
    expect(valueAt([], 5, 7)).toBe(7);
  });
  it('cuts a window that starts from the value at its left edge', () => {
    expect(windowed(points, 15)).toEqual([
      { time: 5, value: 1 },
      { time: 10, value: 2 },
      { time: 20, value: 3 },
    ]);
    expect(windowed(points, null)).toEqual(points);
  });
  it('thins to at most max points keeping the last, and buckets to the last point per bucket', () => {
    const many = Array.from({ length: 1000 }, (_, i) => ({ time: i, value: i }));
    const thinned = thin(many, 400);
    expect(thinned).toHaveLength(401);
    expect(thinned.at(-1)).toEqual({ time: 999, value: 999 });
    expect(thin(points, 400)).toEqual(points);
    expect(bucketed(many, 500)).toEqual([
      { time: 0, value: 499 },
      { time: 500, value: 999 },
    ]);
    expect(toPoints([{ time: 1, sharePrice: 1.5, nav: 0, earned: 0 }])).toEqual([{ time: 1, value: 1.5 }]);
  });
});

describe('portfolio', () => {
  const ms = (d: number) => d * DAY * 1000;
  const raw = [
    [
      'allTime',
      {
        accountValueHistory: [
          [ms(0), '0'],
          [ms(1), '0'],
          [ms(2), '1000'],
          [ms(9), '1100'],
          [ms(16), '2100'],
        ],
        pnlHistory: [
          [ms(0), '0'],
          [ms(1), '0'],
          [ms(2), '0'],
          [ms(9), '100'],
          [ms(16), '100'],
        ],
        vlm: '5000',
      },
    ],
    ['month', { accountValueHistory: [[ms(16), '2100']], pnlHistory: [[ms(16), '0']], vlm: '2000' }],
  ] as const;

  it('trims the zero padding before the account held money, keeping the last zero (B4)', () => {
    const t = trimLeadingEmpty(raw[0][1] as never);
    expect(t.accountValueHistory[0]).toEqual([ms(1), '0']);
    expect(t.pnlHistory).toHaveLength(4);
  });

  it('builds a PnL index that deposits do not move', () => {
    const index = pnlIndex(raw as never);
    expect(index[0]).toEqual({ time: DAY, value: 1 });
    expect(index.at(-1)!.value).toBeCloseTo(1.1, 12); // +100 on 1 000, then a 1 000 deposit with no PnL
    expect(index.every((p) => p.value > 0)).toBe(true);
  });

  it('reads the windows’ PnL, volume, the USD lines and the last account value', () => {
    const w = windowFigures(raw as never);
    expect(w.pnl.all).toBe(100);
    expect(w.volume.all).toBe(5000);
    expect(w.volume.month).toBe(2000);
    expect(w.pnl.day).toBeNull();
    expect(windowFigures(null).pnl.all).toBeNull();
    expect(portfolioSeries(raw as never, 'tvl').at(-1)).toEqual({ time: 16 * DAY, value: 2100 });
    expect(lastAccountValue(raw as never)).toBe(2100);
    expect(lastAccountValue(raw as never, ['perpAllTime'])).toBeNull();
    expect(portfolioWindows([]).windows.allTime).toBeUndefined();
  });
});

describe('fees', () => {
  it('sums the commission paid inside withdrawals and the explicit rows (B3)', () => {
    const paid = leaderCommissionPaid([
      { type: 'vaultWithdraw', usd: -900, commission: 12.5 },
      { type: 'vaultWithdraw', usd: -100, commission: null },
      { type: 'vaultLeaderCommission', usd: 2 },
      { type: 'vaultDeposit', usd: 500 },
    ]);
    expect(paid).toBe(14.5);
    expect(feeSharesValue(10, 1.2)).toBe(12);
    expect(feeSharesValue(10, null)).toBeNull();
    expect(bpsOfFraction(0.1)).toBe(1000);
  });
});

describe('stake and tvl', () => {
  it('takes the leader’s share of the supply, or of the value, at most 1', () => {
    expect(leaderStake(25n, 100n)).toBe(0.25);
    expect(leaderStake(25, 100)).toBe(0.25);
    expect(leaderStake(10n, 0n)).toBeNull();
    expect(stakeOfValue(120, 100)).toBe(1);
    expect(stakeOfValue(50, null)).toBeNull();
  });

  it('sums a parent vault’s own account and its children (B1), else falls back to the portfolio and the stats file', () => {
    expect(parentTvl(7_710_599, [{ tvl: 100 }, { tvl: 132_446_978 }])).toBe(140_157_677);
    expect(parentTvl(7_710_599, [{ tvl: 100 }, { tvl: null }])).toBeNull();
    expect(parentTvl(7_710_599, [])).toBeNull();
    expect(
      nativeTvl({
        relationship: 'parent',
        own: 7_710_599,
        children: [{ tvl: null }],
        portfolioLast: 140_157_688,
        statsTvl: 140_160_078,
      }),
    ).toBe(140_157_688);
    expect(
      nativeTvl({ relationship: 'parent', own: 7_710_599, children: [], portfolioLast: null, statsTvl: 140_160_078 }),
    ).toBe(140_160_078);
    // A normal vault's own account is the vault.
    expect(nativeTvl({ relationship: 'normal', own: 4_470_000, children: [], portfolioLast: 4_500_000 })).toBe(
      4_470_000,
    );
    expect(nativeTvl({ relationship: null, own: null, children: [], portfolioLast: null })).toBeNull();
  });
});

describe('exposure and account', () => {
  const positions = [
    { coin: 'BTC', size: 1, entryPx: 100, positionValue: 110, unrealizedPnl: 10, leverage: 10, marginUsed: 12 },
    { coin: 'ETH', size: -2, entryPx: 50, positionValue: 90, unrealizedPnl: 10, leverage: 5, marginUsed: null },
  ];
  it('sums notional, PnL and margin, splits long and short', () => {
    const s = positionsSummary(positions);
    expect(s).toMatchObject({
      count: 2,
      notionalUsd: 200,
      unrealizedPnl: 20,
      long: 110,
      short: 90,
      coins: ['BTC', 'ETH'],
    });
    expect(s.marginUsed).toBe(12 + 90 / 5);
    expect(marginOf({ positionValue: 90, leverage: 5 })).toBe(18);
    expect(leverage(200, 100)).toBe(2);
    expect(leverage(200, 0)).toBeNull();
    expect(marginUsage(30, 100)).toBe(0.3);
  });
  it('re-marks a position at a live price and halves the initial margin for maintenance', () => {
    expect(remark({ size: -2, entryPx: 50 }, 45)).toEqual({ positionValue: 90, unrealizedPnl: 10 });
    expect(maintenanceMargin(1000, 20)).toBe(25);
  });
  it('parses a clearinghouseState once for both packages', () => {
    const parsed = parseClearinghouse({
      marginSummary: { accountValue: '1000', totalMarginUsed: '110', totalNtlPos: '550' },
      crossMaintenanceMarginUsed: '27.5',
      withdrawable: '880',
      assetPositions: [
        {
          position: {
            coin: 'BTC',
            szi: '0.01',
            entryPx: '50000',
            positionValue: '550',
            unrealizedPnl: '50',
            marginUsed: '55',
            returnOnEquity: '0.1',
            liquidationPx: '45000',
            leverage: { type: 'cross', value: 10 },
            cumFunding: { sinceOpen: '1.5' },
          },
        },
        {
          position: {
            coin: 'ETH',
            szi: '0',
            entryPx: null,
            positionValue: '0',
            unrealizedPnl: '0',
            liquidationPx: null,
            leverage: null,
          },
        },
      ],
    });
    expect(parsed).toMatchObject({
      accountValue: 1000,
      marginUsed: 110,
      withdrawable: 880,
      notional: 550,
      maintenanceMargin: 27.5,
    });
    expect(parsed.positions).toHaveLength(1);
    expect(parsed.positions[0]).toMatchObject({
      coin: 'BTC',
      size: 0.01,
      markPx: 55_000,
      leverageType: 'cross',
      funding: -1.5,
      liquidationPx: 45_000,
    });
  });
});

describe('record, risk, figures', () => {
  it('counts whole days of record and whether a period fits in it', () => {
    expect(ageDays(0, 2.5 * DAY)).toBe(2);
    expect(ageDays(null, DAY)).toBeNull();
    expect(hasRecord(29, 'month')).toBe(false);
    expect(hasRecord(30, 'month')).toBe(true);
    expect(hasRecord(null, 'all')).toBe(true);
  });
  it('grades risk on the worst fall: 5 / 12 / 25 %', () => {
    expect(riskLevel(0.049, 10)).toBe(1);
    expect(riskLevel(0.05, 10)).toBe(2);
    expect(riskLevel(0.12, 10)).toBe(3);
    expect(riskLevel(0.25, 10)).toBe(4);
    expect(riskLevel(0.3, 0)).toBe(0);
    expect(riskLevel(null, 10)).toBe(0);
  });
  it('publishes every figure of a line from one function, with the scores that follow', () => {
    const line = Array.from({ length: 101 }, (_, i) => ({
      time: i * DAY,
      value: 1 + 0.002 * i - (i === 95 ? 0.1 : 0),
    }));
    const f = lineFigures(line);
    expect(f.day).toBeCloseTo((1 + 0.2) / (1 + 0.198) - 1, 12);
    expect(f.month).toBeCloseTo((1 + 0.2) / (1 + 0.14) - 1, 12);
    expect(f.all).toBeCloseTo(0.2, 12);
    expect(f.maxDrawdown).toBeCloseTo(1 - (1 + 0.19 - 0.1) / (1 + 0.188), 12);
    expect(f.monthDrawdown).toBe(f.maxDrawdown);
    const s = vaultScores(f, {
      created: 0,
      now: 100 * DAY,
      address: '0x1',
      kind: 'public',
      relationship: null,
      stopped: false,
      tvl: 20_000,
      leaderStake: 0.1,
    });
    expect(s.recordDays).toBe(100);
    expect(s.riskLevel).toBe(2);
    expect(s.votw).toBeCloseTo(f.month! / Math.max(f.monthDrawdown!, 0.05), 12);
    // Under 30 days of record the month and the score are not measured.
    const young = lineFigures(line.slice(0, 20));
    expect(young.month).toBeNull();
    expect(
      vaultScores(young, {
        created: 0,
        now: 19 * DAY,
        address: '0x1',
        kind: 'public',
        relationship: null,
        stopped: false,
        tvl: 20_000,
        leaderStake: 0.1,
      }).votw,
    ).toBeNull();
  });
});

describe('holdings and pnl', () => {
  const now = 100 * DAY;
  const holdings = [
    {
      usd: 110,
      history: [
        { time: now - 30 * DAY, value: 1 },
        { time: now - DAY, value: 1.0 },
        { time: now - HOUR, value: 1.05 },
        { time: now, value: 1.1 },
      ],
    },
  ];
  it('moves each holding back along its line and measures today against exactly 24 hours ago', () => {
    expect(holdingsValueAt(holdings, now)).toBeCloseTo(110);
    expect(holdingsValueAt(holdings, now - DAY)).toBeCloseTo(100);
    expect(holdingsDayChange(holdings, now)).toBeCloseTo(10);
    const series = holdingsSeries(holdings, now, 30, 2);
    expect(series[0]).toBeCloseTo(100);
    expect(series[1]).toBeCloseTo(110);
    expect(holdingsSeries([], now)).toEqual([]);
  });
  it('estimates earnings from price moves times shares held, not deposits', () => {
    const earned = cumulativeEarned([
      { time: 0, sharePrice: 1, supply: 100, nav: 100 },
      { time: 1, sharePrice: 1.1, supply: 200, nav: 220 },
      { time: 2, sharePrice: 1.2, supply: 50, nav: 60 },
    ]);
    expect(earned.map((p) => p.earned).map((v) => Number(v.toFixed(9)))).toEqual([0, 10, 15]);
    expect(earnedOver(earned, 1)).toBeCloseTo(5);
    expect(earnedOver([], MONTH)).toBeNull();
  });
});
