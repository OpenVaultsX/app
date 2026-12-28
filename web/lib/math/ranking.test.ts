import { describe, expect, it } from 'vitest';

import {
  competes,
  curated,
  isProtocolVault,
  rankings,
  topThisMonth,
  vaultOfTheWeek,
  votwEligible,
  votwOf,
  votwScore,
  type Rankable,
} from './ranking.ts';
import { RANKED_MIN_TVL, VOTW_MIN_DAYS, VOTW_MIN_DRAWDOWN } from './thresholds.ts';

let n = 0;
const vault = (over: Partial<Rankable> & { name?: string }): Rankable & { name: string } => ({
  name: over.name ?? `v${n}`,
  address: `0x${(++n).toString(16).padStart(40, '0')}`,
  kind: 'public',
  relationship: null,
  stopped: false,
  tvl: 20_000,
  ageDays: 120,
  month: 0.02,
  monthDrawdown: 0.04,
  maxDrawdown: 0.04,
  leaderStake: 0.1,
  ...over,
});

describe('vault of the week', () => {
  it('scores the 30-day return per point of 30-day drawdown, the drawdown floored at 5 %', () => {
    expect(VOTW_MIN_DRAWDOWN).toBe(0.05);
    expect(votwScore(0.1, 0.2)).toBeCloseTo(0.5, 12);
    expect(votwScore(0.1, 0.01)).toBeCloseTo(2, 12); // not 10: the floor
    expect(votwScore(0.1, 0)).toBeCloseTo(2, 12); // a vault that never fell does not divide by zero
    expect(votwScore(null, 0.1)).toBeNull();
    expect(votwScore(0.1, null)).toBeNull();
  });

  it('needs 90 days of record, $10K, a positive month, a measured drawdown, and a running, non-protocol vault', () => {
    expect(VOTW_MIN_DAYS).toBe(90);
    expect(RANKED_MIN_TVL).toBe(10_000);
    expect(votwEligible(vault({}))).toBe(true);
    expect(votwEligible(vault({ ageDays: 89 }))).toBe(false);
    expect(votwEligible(vault({ tvl: 9_999 }))).toBe(false);
    expect(votwEligible(vault({ month: 0 }))).toBe(false);
    expect(votwEligible(vault({ month: -0.01 }))).toBe(false);
    expect(votwEligible(vault({ monthDrawdown: null }))).toBe(false);
    expect(votwEligible(vault({ stopped: true }))).toBe(false);
    expect(votwEligible(vault({ excluded: true }))).toBe(false);
    expect(votwOf(vault({ ageDays: 89 }))).toBeNull();
    expect(votwOf(vault({ month: 0.1, monthDrawdown: 0.1 }))).toBeCloseTo(1, 12);
  });

  it('leaves Hyperliquid’s own vaults out: HLP (parent) and its strategies (children), never a leader’s vault', () => {
    expect(isProtocolVault({ kind: 'hyperliquid', relationship: 'parent' })).toBe(true);
    expect(isProtocolVault({ kind: 'hyperliquid', relationship: 'child' })).toBe(true);
    expect(isProtocolVault({ kind: 'hyperliquid', relationship: 'normal' })).toBe(false);
    expect(isProtocolVault({ kind: 'public', relationship: null })).toBe(false);
    const hlp = vault({ name: 'hlp', kind: 'hyperliquid', relationship: 'parent', month: 0.5, monthDrawdown: 0.01 });
    const leader = vault({
      name: 'leader',
      kind: 'hyperliquid',
      relationship: 'normal',
      month: 0.1,
      monthDrawdown: 0.05,
    });
    const ours = vault({ name: 'ours', month: 0.08, monthDrawdown: 0.05 });
    expect(votwEligible(hlp)).toBe(false);
    expect(vaultOfTheWeek([hlp, leader, ours])?.name).toBe('leader');
    // Top this month keeps the same exclusions as before: HLP competes there.
    expect(topThisMonth([hlp, leader, ours]).map((v) => v.name)).toEqual(['hlp', 'leader', 'ours']);
  });

  it('picks the best score, ties to the larger vault, then the address', () => {
    const a = vault({ name: 'a', month: 0.1, monthDrawdown: 0.1, tvl: 50_000 });
    const b = vault({ name: 'b', month: 0.1, monthDrawdown: 0.1, tvl: 60_000 });
    const c = vault({ name: 'c', month: 0.3, monthDrawdown: 0.5 }); // 0.6
    expect(vaultOfTheWeek([a, b, c])?.name).toBe('b');
    expect(vaultOfTheWeek([])).toBeNull();
  });
});

describe('top this month and the leader sets', () => {
  it('top: best 30-day return with a month of record and $10K+', () => {
    const list = [
      vault({ name: 'young', month: 0.9, ageDays: 29 }),
      vault({ name: 'small', month: 0.9, tvl: 100 }),
      vault({ name: 'stopped', month: 0.9, stopped: true }),
      vault({ name: 'b', month: 0.05 }),
      vault({ name: 'a', month: 0.1 }),
      vault({ name: 'none', month: null }),
    ];
    expect(topThisMonth(list).map((v) => v.name)).toEqual(['a', 'b']);
    expect(topThisMonth(list, 1).map((v) => v.name)).toEqual(['a']);
  });

  it('steadiest: lowest 30-day drawdown among vaults with a positive month', () => {
    const list = [
      vault({ name: 'a', monthDrawdown: 0.08 }),
      vault({ name: 'b', monthDrawdown: 0.02 }),
      vault({ name: 'losing', monthDrawdown: 0.01, month: -0.01 }),
      vault({ name: 'flat', monthDrawdown: 0.01, month: 0 }),
      vault({ name: 'young', monthDrawdown: 0.01, ageDays: 20 }),
    ];
    expect(curated(list, 'steady').map((v) => v.name)).toEqual(['b', 'a']);
  });

  it('most skin: highest leader stake', () => {
    const list = [
      vault({ name: 'a', leaderStake: 0.1 }),
      vault({ name: 'b', leaderStake: 0.5 }),
      vault({ name: 'c', leaderStake: null }),
    ];
    expect(curated(list, 'skin').map((v) => v.name)).toEqual(['b', 'a']);
  });

  it('new: youngest first, with 7+ days of record and $10K+', () => {
    const list = [
      vault({ name: 'a', ageDays: 50 }),
      vault({ name: 'b', ageDays: 8 }),
      vault({ name: 'c', ageDays: 5 }),
      vault({ name: 'd', ageDays: 9, tvl: 500 }),
    ];
    expect(curated(list, 'fresh').map((v) => v.name)).toEqual(['b', 'a']);
  });

  it('answers every panel from one list', () => {
    const list = [
      vault({ name: 'a', month: 0.2, leaderStake: 0.1 }),
      vault({ name: 'b', month: 0.1, leaderStake: 0.5 }),
    ];
    const r = rankings(list);
    expect(r.votw?.name).toBe('a');
    expect(r.topMonth.map((v) => v.name)).toEqual(['a', 'b']);
    expect(r.choose.skin.map((v) => v.name)).toEqual(['b', 'a']);
    expect(r.choose.top.map((v) => v.name)).toEqual(['a', 'b']);
  });

  it('leaves a vault that refuses deposits, or is closed, out of every panel; unknown flags do not exclude it', () => {
    const refused = vault({
      name: 'refused',
      month: 0.5,
      monthDrawdown: 0.01,
      leaderStake: 0.9,
      depositState: 'refused',
    });
    const closed = vault({ name: 'closed', month: 0.4, monthDrawdown: 0.01, leaderStake: 0.8, depositState: 'closed' });
    const unread = vault({
      name: 'unread',
      month: 0.3,
      monthDrawdown: 0.01,
      leaderStake: 0.7,
      depositState: 'unknown',
    });
    const open = vault({ name: 'open', month: 0.1, monthDrawdown: 0.02, leaderStake: 0.1, depositState: 'open' });
    expect(competes(refused)).toBe(false);
    expect(competes(closed)).toBe(false);
    expect(competes(unread)).toBe(true);
    expect(competes(vault({}))).toBe(true); // a list without the field (older answers) competes as before
    const r = rankings([refused, closed, unread, open]);
    expect(r.votw?.name).toBe('unread');
    expect(r.topMonth.map((v) => v.name)).toEqual(['unread', 'open']);
    expect(r.choose.top.map((v) => v.name)).toEqual(['unread', 'open']);
    expect(r.choose.steady.map((v) => v.name)).toEqual(['unread', 'open']);
    expect(r.choose.skin.map((v) => v.name)).toEqual(['unread', 'open']);
    expect(r.choose.fresh.map((v) => v.name)).toEqual(['unread', 'open']);
  });
});
