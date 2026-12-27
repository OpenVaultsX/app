import { describe, expect, it } from 'vitest';

import { maxDrawdown, returnOver, windowed } from '@/lib/performance/metrics';
import { DAY } from '@/lib/vaults/stats';

import alpha032 from './__fixtures__/alpha-032.vaultDetails.json';
import { hyperliquidVaultFigures, type HyperliquidDetailsInput } from './hyperliquidDetails';
import { fromHyperliquid } from './listing';

// vaultDetails of alpha-032 (0x7d97…6e7ef) read from mainnet on 2026-12-27, trimmed to allTime/month/week and two
// followers. Its all-time series is weekly; in the week to 2026-08-26 it lost $163,804 while starting from $147,025,
// because deposits arrived inside the week. Dividing by the starting value made that step −111% and the index negative.
const details = alpha032 as unknown as HyperliquidDetailsInput;

describe('Hyperliquid vault page figures (alpha-032)', () => {
  const figures = hyperliquidVaultFigures(details);

  it('keeps the PnL index positive, its drawdown within 0..100%', () => {
    expect(Math.min(...figures.history.map((p) => p.sharePrice))).toBeGreaterThan(0);
    const worst = maxDrawdown(figures.history);
    expect(worst).toBeGreaterThan(0.9); // the vault really did lose most of its capital in Aug–Oct
    expect(worst).toBeLessThan(1);
  });

  it('shows the same 30-day return and 30-day drawdown as its Discover row', () => {
    const month = details.portfolio.find(([name]) => name === 'month')![1];
    const week = details.portfolio.find(([name]) => name === 'week')![1];
    const [row] = fromHyperliquid([
      {
        apr: details.apr,
        pnls: [
          ['month', month.pnlHistory.map(([, pnl]) => pnl)],
          ['week', week.pnlHistory.map(([, pnl]) => pnl)],
        ],
        summary: {
          name: 'alpha-032',
          vaultAddress: '0x7d97f7cb48ecc966d75a746b811ca93f1fd6e7ef',
          leader: '0x11eaed910eefa22056ef5d2aefb0d632cc0f6906',
          tvl: String(figures.tvl),
          isClosed: false,
          relationship: { type: 'normal' },
          createTimeMillis: 1_770_850_200_044,
        },
      },
    ]);
    expect(figures.month).toBeCloseTo(0.1927, 4);
    expect(figures.month).toBe(row.month);
    expect(figures.drawdown).toBeCloseTo(0.0689, 4);
    expect(figures.drawdown).toBe(row.drawdown);
    expect(figures.tvl).toBeCloseTo(277_467.05, 2);
  });

  it('gives an index whose 30-day change is near Hyperliquid’s 30-day return', () => {
    // Different methods (a time-weighted index against Hyperliquid's APR), same story: about +20%.
    expect(returnOver(figures.history, 30 * DAY)).toBeCloseTo(0.2005, 3);
  });

  it('measures a chart period from the value at its left edge, like returnOver', () => {
    const series = figures.history.map((p) => ({ time: p.time, value: p.sharePrice }));
    const last90 = windowed(series, 90 * DAY);
    const change = last90.at(-1)!.value / last90[0].value - 1;
    expect(change).toBeCloseTo(returnOver(figures.history, 90 * DAY)!, 10);
    // The first weekly sample inside the window is the trough after a −69% week: measured from it, +279%.
    expect(change).toBeCloseTo(0.1793, 3);
  });

  it('has no 30-day figures without an APR or a month series', () => {
    const bare = hyperliquidVaultFigures({ apr: Number.NaN, portfolio: [] });
    expect(bare).toEqual({ history: [], tvl: 0, month: null, drawdown: null });
  });
});
