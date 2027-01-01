import { describe, expect, it } from 'vitest';
import type { Address } from 'viem';

import type { VaultSummary } from '@/lib/hooks/useVaultList';
import { HLP_VAULT, PROTOCOL_LEADER } from '@/lib/math/deposits';
import { TradingMode } from '@/lib/types/vault';
import alpha032 from '@/lib/vaults/__fixtures__/alpha-032.vaultDetails.json';
import {
  hyperliquidDetailFigures,
  hyperliquidLockupSeconds,
  type HyperliquidDetailsInput,
} from '@/lib/vaults/hyperliquid';
import { fromHyperliquid } from '@/lib/vaults/listing';
import { DAY } from '@/lib/vaults/stats';

import { hyperliquidStats, identityOf, ourVaultStats } from './stats';

const LEADER = '0x00000000000000000000000000000000000000aa' as const;
const E18 = 10n ** 18n;

const vault: VaultSummary = {
  address: '0x00000000000000000000000000000000000000c1',
  factory: '0x00000000000000000000000000000000000000f1',
  name: 'Ours',
  state: {
    leader: LEADER,
    mode: TradingMode.Strict,
    activated: true,
    emergency: false,
    agent: LEADER,
    totalSupply: 1000n * E18,
    checkpointPrice: 0n,
    checkpointAt: 0n,
    lockedShares: 0n,
    idleAssets: 0n,
    nextWithdrawalId: 0n,
    emergencyAt: 0n,
  },
  netAssets: 1_100_000_000n,
  sharePrice: (11n * E18) / 10n,
  depositsClosed: false,
  leaderShares: null,
};

const NOW = 200 * DAY;
// 1.0 → 1.5 (day 100) → 0.9 (day 150, the whole record's worst: −40%) → 1.0 → 1.1 (day 200); in the last 30 days
// only 1.0 → 1.1, no fall.
const prices: [number, number][] = [
  [0, 1],
  [100, 1.5],
  [150, 0.9],
  [169, 1.0],
  [185, 1.05],
  [190, 1.02],
  [200, 1.1],
];
const history = {
  points: prices.map(([day, sharePrice]) => ({ time: day * DAY, sharePrice, nav: 1000 * sharePrice, earned: 0 })),
  samples: { asked: prices.length, failed: 0 },
  activity: [],
  depositors: [{ account: LEADER, shares: 200n * E18 }],
  holderEvents: [],
};

describe('one of our vaults as VaultStats', () => {
  it('gives the whole record’s drawdown and the 30-day one from the same share-price history', () => {
    const s = ourVaultStats({ vault, history, terms: {}, profile: undefined, now: NOW, marketLabel: String });
    expect(s.maxDrawdown).toBeCloseTo(0.4, 10);
    expect(s.monthDrawdown).toBeCloseTo(1 - 1.02 / 1.05, 10);
    expect(s.leaderStake).toBeCloseTo(0.2, 10);
    expect(s.ageDays).toBe(200);
    expect(s.history).toHaveLength(prices.length);
  });

  it('measures the 24-hour and 7-day returns on the same series as the month', () => {
    const s = ourVaultStats({ vault, history, terms: {}, profile: undefined, now: NOW, marketLabel: String });
    // The last samples are at days 190 and 200: both short windows start from day 190 (the last point before them).
    expect(s.week).toBeCloseTo(1.1 / 1.02 - 1, 10);
    expect(s.day).toBeCloseTo(1.1 / 1.02 - 1, 10);
    expect(s.month).toBeCloseTo(1.1 / 1.0 - 1, 10);
    expect(s.sinceLaunch).toBeCloseTo(0.1, 10);
  });

  it('takes the leader’s stake from the contract read, with or without the event log', () => {
    // Seed only, no depositors: the leader holds every share. The log read failed (the public RPC refuses
    // eth_getLogs over 1000 blocks), so `history` is undefined; the stake must still read 100%.
    const seeded = { ...vault, leaderShares: vault.state.totalSupply };
    const s = ourVaultStats({
      vault: seeded,
      history: undefined,
      terms: {},
      profile: undefined,
      now: NOW,
      marketLabel: String,
    });
    expect(s.leaderStake).toBe(1);
    expect(s.leaderStakeUsd).toBeCloseTo(1100, 6);
    // With a log that disagrees, the contract read wins.
    const read = ourVaultStats({
      vault: { ...vault, leaderShares: 500n * E18 },
      history,
      terms: {},
      profile: undefined,
      now: NOW,
      marketLabel: String,
    });
    expect(read.leaderStake).toBeCloseTo(0.5, 10);
    // Without the read the log still answers; without either it is unknown, not zero.
    expect(
      ourVaultStats({ vault, history, terms: {}, profile: undefined, now: NOW, marketLabel: String }).leaderStake,
    ).toBeCloseTo(0.2, 10);
    expect(
      ourVaultStats({ vault, history: undefined, terms: {}, profile: undefined, now: NOW, marketLabel: String })
        .leaderStake,
    ).toBeNull();
  });

  it('says what is still loading instead of guessing', () => {
    const s = ourVaultStats({
      vault,
      history: undefined,
      terms: {},
      profile: undefined,
      now: NOW,
      marketLabel: String,
    });
    expect(s).toMatchObject({ maxDrawdown: null, leaderStake: null, feeBps: null, depositors: null });
    expect(s.gaps).toMatchObject({ maxDrawdown: 'loading', feeBps: 'loading', depositors: 'loading' });
    expect(s).toMatchObject({ day: null, week: null, month: null });
    expect(s.gaps).toMatchObject({ day: 'loading', week: 'loading', month: 'loading' });
  });
});

// vaultDetails of alpha-032 (0x7d97…6e7ef) read from mainnet on 2026-12-27, trimmed to allTime/month/week and two
// followers (one who left, equity 0, and one with $23). Its all-time series is weekly; in the week to 2026-08-26 it
// lost $163,804 while starting from $147,025, because deposits arrived inside the week.
const details = alpha032 as unknown as HyperliquidDetailsInput;
const HL_NOW = 1_798_331_398; // the fixture's last sample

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

describe('a Hyperliquid vault as VaultStats', () => {
  it('locks deposits 4 days in HLP and 1 day in leaders’ vaults (knowledge V1)', () => {
    expect(hyperliquidLockupSeconds('parent')).toBe(4 * DAY);
    expect(hyperliquidLockupSeconds('normal')).toBe(DAY);
    expect(
      hyperliquidStats(identityOf(row('parent')), row('parent'), { status: 'loading' }, HL_NOW).lockupSeconds,
    ).toBe(4 * DAY);
  });

  it('gives the stats-file figures at once and says the vaultDetails ones are loading', () => {
    const r = row();
    const s = hyperliquidStats(identityOf(r), r, { status: 'loading' }, HL_NOW);
    expect(s).toMatchObject({ mode: 'hyperliquid', tvl: 277_467.052918, maxDrawdown: null, leaderStake: null });
    // The 30-day return waits for vaultDetails' PnL index: the stats file's APR is not the ranked figure.
    expect(s.month).toBeNull();
    expect(s.gaps?.month).toBe('loading');
    expect(s.ageDays).toBe(324);
    expect(s.gaps).toMatchObject({
      maxDrawdown: 'loading',
      leaderStake: 'loading',
      depositors: 'loading',
      sharePrice: 'hlNoShares',
      medianResult: 'hlNotGiven',
    });
    expect(hyperliquidStats(identityOf(r), r, { status: 'error' }, HL_NOW).gaps?.feeBps).toBe('unavailable');
  });

  it('fills the vaultDetails figures on the same definitions as the vault page', () => {
    const r = row();
    const figures = hyperliquidDetailFigures(details);
    const s = hyperliquidStats(identityOf(r), r, { status: 'ready', figures }, HL_NOW);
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
    const s = hyperliquidStats(identityOf(row()), null, { status: 'ready', figures }, HL_NOW);
    expect(s.tvl).toBeCloseTo(277_467.05, 2);
    expect(s.ageDays).toBeNull();
    expect(s.gaps?.ageDays).toBe('loading');
  });

  it('has no deposit verdict before vaultDetails answers (unknown, never open), then the flags decide', () => {
    const r = row();
    expect(hyperliquidStats(identityOf(r), r, { status: 'loading' }, HL_NOW)).toMatchObject({
      depositState: 'unknown',
      depositReason: 'unread',
    });
    expect(hyperliquidStats(identityOf(r), r, { status: 'error' }, HL_NOW).depositState).toBe('unknown');
    const figures = hyperliquidDetailFigures(details);
    expect(hyperliquidStats(identityOf(r), r, { status: 'ready', figures }, HL_NOW)).toMatchObject({
      depositState: 'open',
      depositReason: null,
    });
    const off = hyperliquidDetailFigures({ ...details, allowDeposits: false });
    expect(hyperliquidStats(identityOf(r), r, { status: 'ready', figures: off }, HL_NOW)).toMatchObject({
      depositsClosed: true,
      depositState: 'refused',
      depositReason: 'depositsOff',
    });
    const closed = hyperliquidDetailFigures({ ...details, isClosed: true });
    expect(hyperliquidStats(identityOf(r), r, { status: 'ready', figures: closed }, HL_NOW).depositState).toBe(
      'closed',
    );
  });

  it('refuses the Liquidator from the stats-file row alone (protocol leader, not HLP); HLP stays open', () => {
    // The stats file lists the Liquidator as a normal, open vault led by 0xcccc…cccc, and vaultDetails says
    // allowDeposits true (live 2026-12-28); app.hyperliquid.xyz refuses deposits into it.
    const liquidator = {
      ...row(),
      address: '0x63c621a33714ec48660e32f2374895c8026a3a00' as Address,
      leader: PROTOCOL_LEADER as Address,
      name: 'Liquidator',
    };
    expect(hyperliquidStats(identityOf(liquidator), liquidator, { status: 'loading' }, HL_NOW)).toMatchObject({
      depositState: 'refused',
      depositReason: 'protocolLeader',
    });
    const figures = hyperliquidDetailFigures(details);
    expect(
      hyperliquidStats(identityOf(liquidator), liquidator, { status: 'ready', figures }, HL_NOW).depositState,
    ).toBe('refused');
    const hlp = { ...row('parent'), address: HLP_VAULT as Address, leader: PROTOCOL_LEADER as Address };
    expect(hyperliquidStats(identityOf(hlp), hlp, { status: 'ready', figures }, HL_NOW)).toMatchObject({
      depositState: 'open',
      depositReason: null,
    });
    expect(hyperliquidStats(identityOf(hlp), hlp, { status: 'loading' }, HL_NOW).depositState).toBe('unknown');
  });
});
