import { describe, expect, it } from 'vitest';

import alpha032 from '../__fixtures__/alpha-032.vaultDetails.json';
import { fromHyperliquid } from '../listing';
import { DAY } from '../stats';
import {
  FOLLOWERS_CAP,
  hyperliquidDetailFigures,
  hyperliquidLockupSeconds,
  hyperliquidStats,
  identityOf,
  type HyperliquidDetailsInput,
} from './hyperliquid';

// vaultDetails of alpha-032 (0x7d97…6e7ef) read from mainnet on 2026-12-27, trimmed to allTime/month/week and two
// followers (one who left, equity 0, and one with $23). Its all-time series is weekly; in the week to 2026-08-26 it
// lost $163,804 while starting from $147,025, because deposits arrived inside the week.
const details = alpha032 as unknown as HyperliquidDetailsInput;
const NOW = 1_798_331_398; // the fixture's last sample

const follower = (user: string, equity: number, pnl: number) => ({
  user,
  vaultEquity: String(equity),
  allTimePnl: String(pnl),
});

const row = (type: 'normal' | 'parent' = 'normal') =>
  fromHyperliquid([
    {
      apr: details.apr,
      pnls: [['month', ['0', '49503.209258']]],
      summary: {
        name: 'alpha-032',
        vaultAddress: '0x7d97f7cb48ecc966d75a746b811ca93f1fd6e7ef',
        leader: '0x11eaed910eefa22056ef5d2aefb0d632cc0f6906',
        tvl: '277467.052918',
        isClosed: false,
        relationship: { type },
        createTimeMillis: 1_770_301_186_094,
      },
    },
  ])[0];

describe('Hyperliquid adapter: vaultDetails figures (alpha-032)', () => {
  const f = hyperliquidDetailFigures(details);

  it('keeps the PnL index positive and measures the whole record’s drawdown on it', () => {
    expect(Math.min(...f.history.map((p) => p.value))).toBeGreaterThan(0);
    expect(f.maxDrawdown).toBeGreaterThan(0.9); // the vault really did lose most of its capital in Aug–Oct
    expect(f.maxDrawdown).toBeLessThan(1);
  });

  it('measures the 30-day drawdown on the same index, within the whole-record one', () => {
    expect(f.monthDrawdown).toBeGreaterThan(0);
    expect(f.monthDrawdown!).toBeLessThan(f.maxDrawdown!);
  });

  it('takes the 30-day return from Hyperliquid’s APR, as app.hyperliquid.xyz does', () => {
    expect(f.month).toBeCloseTo((details.apr * 30) / 365, 12);
    expect(f.month).toBeCloseTo(0.1927, 4);
    expect(f.tvl).toBeCloseTo(277_467.05, 2);
  });

  it('reads leader share, commission and whether deposits are open', () => {
    expect(f.leaderStake).toBeCloseTo(0.42396, 5);
    expect(f.feeBps).toBe(1000);
    expect(f.depositsClosed).toBe(false);
  });

  it('counts depositors with money in, without the leader’s entry or those who left', () => {
    expect(f.depositors).toBe(1);
    expect(f.depositorsCapped).toBe(false);
    const g = hyperliquidDetailFigures({
      ...details,
      followers: [
        follower('Leader', 1000, 50),
        follower('0xa', 10, 1),
        follower('0xb', 10, -1),
        follower('0xc', 0, 3),
        follower('0xd', 5, 2),
      ],
    });
    expect(g.depositors).toBe(3);
    expect(g.inProfit).toBeCloseTo(2 / 3);
  });

  it('marks a full list as capped and gives no in-profit share for it', () => {
    const many = [follower('Leader', 1000, 1), ...Array.from({ length: 99 }, (_, i) => follower(`0x${i}`, 10, 1))];
    const g = hyperliquidDetailFigures({ ...details, followers: many });
    expect(many).toHaveLength(FOLLOWERS_CAP);
    expect(g.depositors).toBe(99);
    expect(g.depositorsCapped).toBe(true);
    expect(g.inProfit).toBeNull();
  });

  it('has no history figures without a portfolio', () => {
    const bare = hyperliquidDetailFigures({ ...details, apr: Number.NaN, portfolio: [] });
    expect(bare).toMatchObject({
      history: [],
      tvl: 0,
      month: null,
      sinceLaunch: null,
      maxDrawdown: null,
      monthDrawdown: null,
    });
  });
});

describe('Hyperliquid adapter: VaultStats', () => {
  it('locks deposits 4 days in HLP and 1 day in leaders’ vaults (knowledge V1)', () => {
    expect(hyperliquidLockupSeconds('parent')).toBe(4 * DAY);
    expect(hyperliquidLockupSeconds('normal')).toBe(DAY);
    expect(hyperliquidStats(identityOf(row('parent')), row('parent'), { status: 'loading' }, NOW).lockupSeconds).toBe(
      4 * DAY,
    );
  });

  it('gives the stats-file figures at once and says the vaultDetails ones are loading', () => {
    const r = row();
    const s = hyperliquidStats(identityOf(r), r, { status: 'loading' }, NOW);
    expect(s).toMatchObject({ mode: 'hyperliquid', tvl: 277_467.052918, maxDrawdown: null, leaderStake: null });
    expect(s.month).toBeCloseTo(0.1927, 4);
    expect(s.ageDays).toBe(324);
    expect(s.gaps).toMatchObject({
      maxDrawdown: 'loading',
      leaderStake: 'loading',
      depositors: 'loading',
      sharePrice: 'hlNoShares',
      medianResult: 'hlNotGiven',
    });
    expect(hyperliquidStats(identityOf(r), r, { status: 'error' }, NOW).gaps?.feeBps).toBe('unavailable');
  });

  it('fills the vaultDetails figures on the same definitions as the vault page', () => {
    const r = row();
    const figures = hyperliquidDetailFigures(details);
    const s = hyperliquidStats(identityOf(r), r, { status: 'ready', figures }, NOW);
    expect(s.maxDrawdown).toBe(figures.maxDrawdown);
    expect(s.monthDrawdown).toBe(figures.monthDrawdown);
    expect(s.sinceLaunch).toBe(figures.sinceLaunch);
    expect(s.history).toBe(figures.history);
    expect(s.leaderStakeUsd).toBeCloseTo(figures.leaderStake * 277_467.052918, 6);
    expect(s.feeBps).toBe(1000);
    expect(s.medianResult).toBeNull();
  });

  it('works on the vault page before the stats file loads, without an age', () => {
    const figures = hyperliquidDetailFigures(details);
    const s = hyperliquidStats(identityOf(row()), null, { status: 'ready', figures }, NOW);
    expect(s.tvl).toBeCloseTo(277_467.05, 2);
    expect(s.ageDays).toBeNull();
    expect(s.gaps?.ageDays).toBe('loading');
  });
});
