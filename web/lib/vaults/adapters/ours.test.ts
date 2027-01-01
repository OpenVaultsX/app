import { describe, expect, it } from 'vitest';

import type { VaultSummary } from '@/lib/hooks/useVaultList';
import { TradingMode } from '@/lib/types/vault';

import { DAY } from '../stats';
import { ourVaultStats } from './ours';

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

describe('our adapter', () => {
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
