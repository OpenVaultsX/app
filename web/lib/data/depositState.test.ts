import { describe, expect, it } from 'vitest';
import type { Address } from 'viem';

import type { Vault } from '@/lib/indexer/model';
import { HLP_VAULT, PROTOCOL_LEADER } from '@/lib/math/deposits';
import { rankings } from '@/lib/math/ranking';
import { rankableOf } from '@/lib/vaults/stats';

import { statsOf } from './apply';
import { figuresOf, recordFromVault } from './indexer/sources';

/**
 * The indexer's list carries a deposit verdict per vault; the site maps it straight into VaultStats, and computes it
 * itself from the same fields when an older indexer answers without one. The Liquidator's shape is the live one of
 * 2026-12-28: `allowDeposits: true`, `isClosed: false`, `relationship: 'normal'`, leader 0xcccc…cccc.
 */
const NOW = 1_798_400_000;
const t = (s: number) => ({ ms: s * 1000, iso: new Date(s * 1000).toISOString() });
const fresh = { source: 'evmFiles', okAt: t(NOW), dataTime: t(NOW), lagS: 0, error: null, errorAt: null };
const flow = { inUsd: 0, outUsd: 0, netUsd: 0, deposits: 0, withdrawals: 0 };
const LIQUIDATOR = '0x63c621a33714ec48660e32f2374895c8026a3a00';

const native = (over: {
  address: string;
  leader: string;
  relationship?: string;
  allowDeposits?: boolean | null;
  isClosed?: boolean | null;
  status?: Partial<Vault['status']>;
}): Vault => ({
  kind: 'hyperliquid',
  address: over.address,
  name: over.address === LIQUIDATOR ? 'Liquidator' : 'Vault',
  leader: over.leader,
  created: t(NOW - 120 * 86_400),
  openvaults: null,
  hyperliquid: {
    relationship: over.relationship ?? 'normal',
    children: null,
    leaderFraction: 0.13,
    leaderCommission: 0,
    allowDeposits: over.allowDeposits === undefined ? true : over.allowDeposits,
    isClosed: over.isClosed === undefined ? false : over.isClosed,
    description: 'This protocol vault is deprecated and will no longer take on any positions.',
    apr: 0,
    detailsAt: t(NOW),
    ledger: {
      firstAt: null,
      lastAt: null,
      unknownDeposits: { count: 0, usd: 0 },
      complete: true,
      holders: 2,
      everDepositors: 2,
      stateAt: t(NOW),
      stateHeight: 1,
      backfill: { users: 0, done: 0 },
    },
  },
  now: {
    tvl: 14_632,
    tvlRaw: null,
    sharePrice: null,
    sharePriceRaw: null,
    totalSharesRaw: null,
    leaderStake: 0.13,
    leaderStakeUsd: 1900,
    depositors: 2,
    depositorsComplete: true,
    inProfit: 1,
    medianResult: 0,
    positions: null,
    idleUsd: null,
    money: null,
    gasHype: null,
  },
  performance: {
    return: { day: 0, week: 0.01, month: 0.3, all: 0.5 },
    maxDrawdown: 0.02,
    monthDrawdown: 0.01,
    votw: null,
    riskLevel: 1,
    recordDays: 120,
    pnl: { day: null, week: null, month: null, all: null },
    volume: { day: null, week: null, month: null, all: null },
    series: ['pnl'],
    sparkline: [
      { time: t(NOW - 86_400 * 100), value: 1 },
      { time: t(NOW), value: 1.5 },
    ],
  },
  flows: { hour: flow, day: flow, week: flow, month: flow, all: flow, lastAt: null },
  fees: { performanceFeeBps: null, leaderCommission: 0, entryFeeBps: null, leaderEarnedUsd: 0, distributedUsd: 0 },
  status: {
    state: 'live',
    depositsOpen: over.allowDeposits === undefined ? true : over.allowDeposits,
    depositState: 'open',
    depositReason: null,
    stoppedAt: null,
    freshness: { evm: fresh, core: fresh, history: null, sources: {} },
    ...over.status,
  },
});

const stats = (v: Vault) => statsOf(recordFromVault(v, NOW), { marketLabel: String })!;

describe('the deposit verdict from the indexer', () => {
  it('maps the verdict the indexer sent (the Liquidator: refused, protocol leader)', () => {
    const v = native({
      address: LIQUIDATOR,
      leader: PROTOCOL_LEADER,
      status: { depositState: 'refused', depositReason: 'protocolLeader' },
    });
    expect(figuresOf(v)).toMatchObject({
      depositsClosed: false,
      depositState: 'refused',
      depositReason: 'protocolLeader',
    });
    const s = stats(v);
    expect(s.depositState).toBe('refused');
    expect(s.depositReason).toBe('protocolLeader');
    expect(s.stopped).toBe(false);
  });

  it('computes the verdict itself from an older indexer answer without one, with the same rule', () => {
    const withoutVerdict = (v: Vault): Vault => {
      const status = { ...v.status } as Partial<Vault['status']>;
      delete status.depositState;
      delete status.depositReason;
      return { ...v, status: status as Vault['status'] };
    };
    const liquidator = withoutVerdict(native({ address: LIQUIDATOR, leader: PROTOCOL_LEADER }));
    expect(figuresOf(liquidator)).toMatchObject({ depositState: 'refused', depositReason: 'protocolLeader' });
    const hlp = withoutVerdict(native({ address: HLP_VAULT, leader: PROTOCOL_LEADER, relationship: 'parent' }));
    expect(figuresOf(hlp)).toMatchObject({ depositState: 'open', depositReason: null });
    const off = withoutVerdict(
      native({
        address: '0x1000000000000000000000000000000000000001',
        leader: '0x1000000000000000000000000000000000000002',
        allowDeposits: false,
      }),
    );
    expect(figuresOf(off)).toMatchObject({ depositState: 'refused', depositReason: 'depositsOff' });
    const unread = withoutVerdict(
      native({
        address: '0x1000000000000000000000000000000000000001',
        leader: '0x1000000000000000000000000000000000000002',
        allowDeposits: null,
        isClosed: null,
      }),
    );
    expect(figuresOf(unread)).toMatchObject({ depositState: 'unknown', depositReason: 'unread' });
  });

  it('keeps a refused vault out of the ranked panels the site computes from the list', () => {
    const liquidator = stats(
      native({
        address: LIQUIDATOR,
        leader: PROTOCOL_LEADER,
        status: { depositState: 'refused', depositReason: 'protocolLeader' },
      }),
    );
    const open = stats(
      native({
        address: '0x1000000000000000000000000000000000000001' as Address,
        leader: '0x1000000000000000000000000000000000000002',
      }),
    );
    const r = rankings([liquidator, open].map(rankableOf));
    expect(r.votw?.address).toBe(open.address);
    expect(r.topMonth.map((v) => v.address)).toEqual([open.address]);
    expect(r.choose.skin.map((v) => v.address)).toEqual([open.address]);
  });
});
