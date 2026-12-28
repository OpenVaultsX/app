import { describe, expect, it } from 'vitest';
import type { Address } from 'viem';

import { IndexerClient } from '@/lib/indexer/client';
import type { Envelope, Vault } from '@/lib/indexer/model';

import { statsOf } from './apply';
import { vaultsEntity } from './entities';
import { directPathEnabled } from './gate';
import { SourceHealth } from './health';
import type { ReadEnv } from './protocol';
import type { DirectReads } from './reads';
import { resolve } from './resolver';

/**
 * With a healthy indexer the lists make no per-vault read: the `vaults` entity resolves to the indexer's one answer
 * and the direct readers (event logs, `portfolio`, `vaultDetails`, the factory's contracts) are never asked; the
 * direct path's hooks stay disabled (`directPathEnabled`) until the indexer fails or answers stale.
 */
const NOW = 1_798_400_000;
const t = (s: number) => ({ ms: s * 1000, iso: new Date(s * 1000).toISOString() });
const fresh = (s: number) => ({ source: 'x', okAt: t(s), dataTime: t(s), lagS: 0, error: null, errorAt: null });
const envelope = <T>(data: T, next: string | null = null): Envelope<T> => ({
  data,
  asOf: t(NOW),
  freshness: { evm: fresh(NOW), core: fresh(NOW), history: null, sources: {} },
  next,
});
const flow = (inUsd: number, outUsd: number) => ({
  inUsd,
  outUsd,
  netUsd: inUsd - outUsd,
  deposits: inUsd ? 1 : 0,
  withdrawals: outUsd ? 1 : 0,
});

const vault = (address: string, kind: Vault['kind'], over: Partial<Vault['performance']> = {}): Vault => ({
  kind,
  address,
  name: `Vault ${address.slice(-1)}`,
  leader: '0x1000000000000000000000000000000000000002',
  created: t(NOW - 120 * 86_400),
  openvaults:
    kind === 'hyperliquid'
      ? null
      : {
          mode: kind === 'public' ? 'strict' : 'agent',
          createdBlock: 1,
          activated: true,
          emergency: false,
          emergencyAt: null,
          agent: null,
          performanceFeeBps: 1000,
          lockupSeconds: 3600,
          maxDrawdownBps: 10_000,
          maxExposureBps: kind === 'public' ? 30_000 : null,
          profile: { name: 'Lead', headline: 'Steady', pitch: '', avatar: '', accent: 1 },
          markets: kind === 'public' ? [0, 1] : [],
          perpDexes: [0],
          trackedSpots: [],
          coreVaults: [],
          queue: { owedUsd: 0, shortfallUsd: 0, items: [] },
          actions: [],
          alerts: [],
          agents: null,
          coreActions: [],
          chainReadAt: t(NOW),
          chainBlock: 1,
        },
  hyperliquid:
    kind === 'hyperliquid'
      ? {
          relationship: 'normal',
          children: null,
          leaderFraction: 0.3,
          leaderCommission: 0.1,
          allowDeposits: true,
          isClosed: false,
          description: null,
          apr: 0.2,
          detailsAt: t(NOW),
          ledger: {
            firstAt: null,
            lastAt: null,
            unknownDeposits: { count: 0, usd: 0 },
            complete: true,
            holders: 3,
            everDepositors: 4,
            stateAt: t(NOW),
            stateHeight: 1,
            backfill: { users: 0, done: 0 },
          },
        }
      : null,
  now: {
    tvl: 50_000,
    tvlRaw: null,
    sharePrice: kind === 'hyperliquid' ? null : 1.1,
    sharePriceRaw: null,
    totalSharesRaw: null,
    leaderStake: 0.3,
    leaderStakeUsd: 15_000,
    depositors: 3,
    depositorsComplete: true,
    inProfit: 0.66,
    medianResult: 0.04,
    positions: null,
    idleUsd: null,
    money: null,
    gasHype: null,
  },
  performance: {
    return: { day: 0.001, week: 0.01, month: 0.05, all: 0.1 },
    maxDrawdown: 0.08,
    monthDrawdown: 0.03,
    votw: 1,
    riskLevel: 2,
    recordDays: 120,
    pnl: { day: null, week: null, month: 2500, all: 5000 },
    volume: { day: null, week: null, month: null, all: null },
    series: ['sharePrice'],
    sparkline: [
      { time: t(NOW - 86_400 * 40), value: 1 },
      { time: t(NOW), value: 1.1 },
    ],
    ...over,
  },
  flows: {
    hour: flow(0, 0),
    day: flow(500, 120),
    week: flow(500, 120),
    month: flow(500, 120),
    all: flow(500, 120),
    lastAt: t(NOW),
  },
  fees: {
    performanceFeeBps: 1000,
    leaderCommission: null,
    entryFeeBps: null,
    leaderEarnedUsd: 12,
    distributedUsd: null,
  },
  status: {
    state: 'live',
    depositsOpen: true,
    depositState: 'open',
    depositReason: null,
    stoppedAt: null,
    freshness: { evm: fresh(NOW), core: fresh(NOW), history: null, sources: {} },
  },
});

/** Direct readers that count every call and answer nothing: with a healthy indexer none may be made. */
function countingReads(): { reads: DirectReads; calls: string[] } {
  const calls: string[] = [];
  const refuse = (name: string) => () => {
    calls.push(name);
    return Promise.reject(new Error(`${name} must not be read while the indexer answers`));
  };
  return {
    calls,
    reads: {
      history: refuse('history'),
      portfolio: refuse('portfolio'),
      hyperliquidVault: refuse('hyperliquidVault'),
      account: refuse('account'),
      fills: refuse('fills'),
      funding: refuse('funding'),
      factoryVaults: refuse('factoryVaults'),
    },
  };
}

const client = (answer: Vault[]) =>
  new IndexerClient({
    baseUrl: 'http://indexer.test',
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as { type: string };
      if (body.type !== 'vaults') throw new Error(`unexpected ${body.type}`);
      return new Response(JSON.stringify(envelope(answer)), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
  });

describe('a healthy indexer: the lists issue no direct read', () => {
  const ours = vault('0x1000000000000000000000000000000000000001', 'public');
  const api = vault('0x1000000000000000000000000000000000000003', 'api');
  const hl = vault('0x2000000000000000000000000000000000000001', 'hyperliquid');

  it('resolves every vault, ours and Hyperliquid’s, from the one `vaults` answer and touches no direct reader', async () => {
    const { reads, calls } = countingReads();
    const env: ReadEnv = { reads, indexer: client([ours, api, hl]) };
    const resolved = await resolve(vaultsEntity, { ours: [] }, { env, nowMs: NOW * 1000, health: new SourceHealth() });
    expect(resolved.source).toBe('indexer');
    expect(resolved.stale).toBe(false);
    expect(resolved.data.map((r) => r.kind)).toEqual(['public', 'api', 'hyperliquid']);
    expect(calls).toEqual([]);
    // Every figure a card, a row or the sidebar shows is in the record; nothing is left for a per-vault read.
    const stats = resolved.data.map((r) => statsOf(r, { marketLabel: (asset) => `M${asset}` })!);
    expect(stats.map((s) => s.name)).toEqual(['Vault 1', 'Vault 3', 'Vault 1']);
    expect(stats[0]).toMatchObject({
      mode: 'public',
      tvl: 50_000,
      month: 0.05,
      sinceLaunch: 0.1,
      maxDrawdown: 0.08,
      monthDrawdown: 0.03,
      ageDays: 120,
      leaderStake: 0.3,
      depositors: 3,
      inProfit: 0.66,
      medianResult: 0.04,
      feeBps: 1000,
      lockupSeconds: 3600,
      markets: ['M0', 'M1'],
      exposureCapBps: 30_000,
      flowDay: 380,
      pnlMonth: 2500,
      votw: 1,
    });
    expect(stats[0].profile?.name).toBe('Lead');
    expect(stats[1].markets).toBeNull();
    expect(stats[2]).toMatchObject({
      mode: 'hyperliquid',
      sharePrice: null,
      feeBps: 1000,
      lockupSeconds: 86_400,
      relationship: 'normal',
    });
    expect(stats[2].gaps?.sharePrice).toBe('hlNoShares');
    expect(stats[0].history).toHaveLength(2);
  });

  it('marks a young vault’s window figures as not measured, never a number in their place', async () => {
    const { reads } = countingReads();
    const young = vault('0x1000000000000000000000000000000000000009', 'api', {
      return: { day: 0.002, week: null, month: null, all: 0.004 },
      monthDrawdown: null,
      votw: null,
      recordDays: 3,
    });
    const env: ReadEnv = { reads, indexer: client([young]) };
    const resolved = await resolve(vaultsEntity, { ours: [] }, { env, nowMs: NOW * 1000, health: new SourceHealth() });
    const s = statsOf(resolved.data[0], { marketLabel: String })!;
    expect(s.month).toBeNull();
    expect(s.gaps?.month).toBe('noRecord');
    expect(s.ageDays).toBe(3);
    expect(s.votw).toBeNull();
  });

  it('a direct record has no figures block: the adapters fill the stats on that path', () => {
    const record = {
      address: '0x1000000000000000000000000000000000000001' as Address,
      kind: 'public' as const,
      asOf: NOW,
      parent: null,
      figures: null,
      history: null,
      depositors: null,
      flows: null,
      money: null,
      ledger: null,
      gaps: {},
    };
    expect(statsOf(record, { marketLabel: String })).toBeNull();
  });
});

describe('directPathEnabled', () => {
  it('turns the direct per-vault reads on only without an indexer, or once it failed, answered stale or fell through', () => {
    expect(directPathEnabled({ source: null, failed: false, stale: false }, false)).toBe(true);
    // Indexer configured, first answer pending: wait, do not read directly.
    expect(directPathEnabled({ source: null, failed: false, stale: false }, true)).toBe(false);
    expect(directPathEnabled({ source: 'indexer', failed: false, stale: false }, true)).toBe(false);
    expect(directPathEnabled({ source: 'indexer', failed: false, stale: true }, true)).toBe(true);
    expect(directPathEnabled({ source: 'direct', failed: false, stale: false }, true)).toBe(true);
    expect(directPathEnabled({ source: null, failed: true, stale: false }, true)).toBe(true);
  });
});
