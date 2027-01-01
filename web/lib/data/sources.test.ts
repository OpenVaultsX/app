import { describe, expect, it } from 'vitest';
import type { Address } from 'viem';

import { feeHolders } from '@/lib/config/network';
import type { VaultHistory } from '@/lib/hooks/useVaultHistory';
import { IndexerClient, IndexerError } from '@/lib/indexer/client';
import type { Activity, Depositor, Envelope, Fill as IndexerFill, Vault } from '@/lib/indexer/model';
import type { CoreAccountView } from '@/lib/types/core';
import { hyperliquidDetailFigures, type HyperliquidDetailsInput } from '@/lib/vaults/adapters/hyperliquid';
import type { VaultStats } from '@/lib/vaults/stats';

import winwin from '../vaults/__fixtures__/winwin.vaultDetails.json';
import { holderResultsOf, holderRowsOf, withHlRecord, withRecord } from './apply';
import {
  directActivity,
  directDepositors,
  directFills,
  directPlatform,
  directPositions,
  directSeries,
  directVault,
  directVaults,
} from './direct/sources';
import { SourceHealth } from './health';
import { INDEXER_HISTORY_STALE_S, INDEXER_STALE_S } from './indexer/client';
import {
  activityItem,
  indexerActivity,
  indexerDepositors,
  indexerFills,
  indexerPlatform,
  indexerPositions,
  indexerSeries,
  indexerVault,
  indexerVaults,
  recordFromVault,
} from './indexer/sources';
import type { ReadContext, ReadEnv } from './protocol';
import type { DirectReads } from './reads';
import { resolve, resolvePage } from './resolver';

/* ------------------------------------------------------------------------------------------- fixtures */

const NOW = 1_798_400_000;
const VAULT = '0x1000000000000000000000000000000000000001' as Address;
const LEADER = '0x1000000000000000000000000000000000000002' as Address;
const A = '0x1000000000000000000000000000000000000003' as Address;
const B = '0x1000000000000000000000000000000000000004' as Address;
const LEFT = '0x1000000000000000000000000000000000000005' as Address;
const t = (s: number) => ({ ms: s * 1000, iso: new Date(s * 1000).toISOString() });
const fresh = (s: number) => ({ source: 'x', okAt: t(s), dataTime: t(s), lagS: 0, error: null, errorAt: null });
const flow = (inUsd: number, outUsd: number, deposits = 1) => ({
  inUsd,
  outUsd,
  netUsd: inUsd - outUsd,
  deposits,
  withdrawals: outUsd ? 1 : 0,
});
const envelope = <T>(data: T, asOf = NOW, next: string | null = null): Envelope<T> => ({
  data,
  asOf: t(asOf),
  freshness: { evm: fresh(asOf), core: fresh(asOf), history: null, sources: {} },
  next,
});

/** `{type:'vault'}` for one of our vaults, as the indexer answers it (live shape, 2026-12-27). */
const answer = (
  over: { asOf?: number; chainAt?: number; accountAt?: number; depositors?: number | null } = {},
): Vault => {
  const asOf = over.asOf ?? NOW;
  return {
    kind: 'api',
    address: VAULT,
    name: 'Test',
    leader: LEADER,
    created: t(NOW - 86_400 * 40),
    openvaults: {
      mode: 'agent',
      createdBlock: 1,
      activated: true,
      emergency: false,
      emergencyAt: null,
      agent: null,
      performanceFeeBps: 1000,
      lockupSeconds: 0,
      maxDrawdownBps: 10_000,
      maxExposureBps: null,
      profile: null,
      markets: [],
      perpDexes: [0],
      trackedSpots: [],
      coreVaults: [],
      queue: { owedUsd: 0, shortfallUsd: 0, items: [] },
      actions: [],
      alerts: [{ code: 'gasLow', leaderOnly: true, until: t(NOW + 60) }],
      agents: null,
      coreActions: [],
      chainReadAt: t(over.chainAt ?? asOf),
      chainBlock: 1,
    },
    hyperliquid: null,
    now: {
      inProfit: 0.4,
      medianResult: 0.02,
      tvl: 1000,
      tvlRaw: '1000000000',
      sharePrice: 1.08,
      sharePriceRaw: '1080000000000000000',
      totalSharesRaw: null,
      leaderStake: 0.5,
      leaderStakeUsd: 500,
      depositors: over.depositors === undefined ? 7 : over.depositors,
      depositorsComplete: true,
      positions: {
        count: 1,
        notionalUsd: 10,
        unrealizedPnl: 0,
        marginUsed: 1,
        coins: ['BTC'],
        readAt: t(over.accountAt ?? asOf),
      },
      idleUsd: 0,
      money: [{ place: 'perpFree', where: null, usd: 10, counted: true, mover: 'anyone' }],
      gasHype: 0.03,
    },
    performance: {
      return: { day: null, week: null, month: null, all: 0.08 },
      maxDrawdown: 0.1,
      monthDrawdown: null,
      votw: null,
      riskLevel: 2,
      recordDays: 40,
      pnl: { day: null, week: null, month: null, all: null },
      volume: { day: null, week: null, month: null, all: null },
      series: ['sharePrice'],
      sparkline: [
        { time: t(NOW - 86_400 * 40), value: 1 },
        { time: t(NOW - 86_400 * 20), value: 1.2 },
        { time: t(NOW), value: 1.08 },
      ],
    },
    flows: {
      hour: flow(50, 0),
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
      leaderEarnedUsd: null,
      distributedUsd: null,
    },
    status: {
      state: 'live',
      depositsOpen: true,
      depositState: 'open',
      depositReason: null,
      stoppedAt: null,
      freshness: { evm: fresh(asOf), core: fresh(asOf), history: null, sources: {} },
    },
  };
};

/** HLP as the indexer answers it today (2026-12-28): a parent whose children are not read yet, a partial ledger. */
const hlp: Vault = {
  ...answer(),
  kind: 'hyperliquid',
  openvaults: null,
  hyperliquid: {
    relationship: 'parent',
    children: [],
    leaderFraction: 0,
    leaderCommission: 0,
    allowDeposits: true,
    isClosed: false,
    description: null,
    apr: null,
    detailsAt: t(NOW),
    ledger: {
      firstAt: t(NOW - 86_400 * 400),
      lastAt: t(NOW),
      unknownDeposits: { count: 1200, usd: 3_000_000 },
      complete: false,
      holders: 23_789,
      everDepositors: 95_413,
      stateAt: t(NOW),
      stateHeight: 1,
      backfill: { users: 95_413, done: 32 },
    },
  },
  now: {
    ...answer().now,
    tvl: null,
    depositors: 23_789,
    depositorsComplete: false,
    inProfit: 0.00008,
    medianResult: 0,
  },
};

const depositor = (address: string, over: Partial<Depositor> = {}): Depositor => ({
  address,
  role: 'depositor',
  since: t(NOW - 86_400),
  lastAt: null,
  netUsd: null,
  flowsSource: 'ledger',
  putIn: 100,
  takenOut: 0,
  value: 110,
  valueSource: 'shares',
  valueAt: t(NOW),
  sharesRaw: (100n * 10n ** 18n).toString(),
  result: 10,
  resultPct: 0.1,
  holding: true,
  lockedUntil: null,
  ...over,
});

const activityRow = (type: string, account: string | null, usdRaw: string, time = NOW): Activity => ({
  id: `hyperevm:0xh:${type}:${account}`,
  time: t(time),
  kind: 'deposit',
  type,
  chain: 'hyperevm',
  account,
  usd: Number(usdRaw) / 1e6,
  usdRaw,
  hash: '0xh',
  block: 1,
  error: null,
  detail: {},
});

const indexerFill: IndexerFill = {
  tid: 1,
  time: t(NOW),
  coin: 'BTC',
  side: 'A',
  px: 49_222,
  sz: 0.08,
  notionalUsd: 3937.76,
  dir: 'Open Short',
  closedPnl: 0,
  fee: 1.77,
  feeToken: 'USDC',
  hash: '0xf',
  crossed: true,
  startPosition: 0,
  source: 'files',
};

/** The direct reads answering from a small event log: the leader's seed, A and B deposited, LEFT came and went. */
const history: VaultHistory = {
  points: [
    { time: NOW - 86_400 * 2, sharePrice: 1, nav: 1000, earned: 0 },
    { time: NOW - 60, sharePrice: 1.1, nav: 1300, earned: 30 },
  ],
  samples: { asked: 24, failed: 0 },
  activity: [
    { kind: 'withdrawal', time: NOW - 1800, account: LEFT, amount: 50_000_000n, txHash: '0x4' },
    { kind: 'deposit', time: NOW - 3000, account: LEFT, amount: 50_000_000n, txHash: '0x3' },
    { kind: 'deposit', time: NOW - 7200, account: B, amount: 100_000_000n, txHash: '0x2' },
    { kind: 'deposit', time: NOW - 86_400 * 2, account: A, amount: 100_000_000n, txHash: '0x1' },
    { kind: 'seed', time: NOW - 86_400 * 2, account: LEADER, amount: 1_000_000_000n, txHash: '0x0' },
  ],
  depositors: [],
  holderEvents: [
    { time: NOW - 86_400 * 2, kind: 'in', account: LEADER, usd: 1000 },
    { time: NOW - 86_400 * 2, kind: 'shares', from: '0x0', to: LEADER, shares: 1000 },
    { time: NOW - 86_400 * 2, kind: 'in', account: A, usd: 100 },
    { time: NOW - 86_400 * 2, kind: 'shares', from: '0x0', to: A, shares: 100 },
    { time: NOW - 7200, kind: 'in', account: B, usd: 100 },
    { time: NOW - 7200, kind: 'shares', from: '0x0', to: B, shares: 95 },
    { time: NOW - 3000, kind: 'in', account: LEFT, usd: 50 },
    { time: NOW - 3000, kind: 'shares', from: '0x0', to: LEFT, shares: 46 },
    { time: NOW - 1800, kind: 'out', account: LEFT, usd: 50 },
    { time: NOW - 1800, kind: 'shares', from: LEFT, to: '0x0', shares: 46 },
  ],
};

const account: CoreAccountView = {
  accountValue: 1000,
  marginUsed: 100,
  withdrawable: 900,
  exposure: 3937,
  maintenanceMargin: 20,
  positions: [
    {
      coin: 'BTC',
      dex: null,
      size: -0.08,
      entryPx: 49_222,
      positionValue: 3937.76,
      unrealizedPnl: -1,
      liquidationPx: 60_000,
      leverage: 5,
      leverageType: 'cross',
      markPx: 49_222,
      roe: -0.01,
      funding: 0,
    },
  ],
  openOrders: [],
  spot: [],
};

const details = winwin as unknown as HyperliquidDetailsInput & {
  followers: { user: string; vaultEquity: string; allTimePnl: string; daysFollowing: number }[];
};
const reads: DirectReads = {
  history: async () => history,
  portfolio: async () => null,
  hyperliquidVault: async () => ({ ...details, figures: hyperliquidDetailFigures(details) }) as never,
  account: async () => account,
  fills: async () => [
    {
      time: NOW * 1000,
      coin: 'BTC',
      side: 'A',
      px: 49_222,
      sz: 0.08,
      dir: 'Open Short',
      fee: 1.77,
      closedPnl: 0,
      liquidation: false,
      hash: '0xf',
    },
  ],
  funding: async () => [],
  factoryVaults: async () => [
    { address: VAULT, kind: 'api', stopped: false, netAssets: 1300 },
    { address: LEADER, kind: 'public', stopped: true, netAssets: 10 },
  ],
};

/** A fake indexer: each `info` type answers from the fixtures, or throws what the test scripts. */
function fakeIndexer(script: Partial<Record<string, unknown | (() => never)>> = {}) {
  const calls: unknown[] = [];
  const client = new IndexerClient({
    baseUrl: 'http://indexer',
    fetchImpl: (async (_url: string, init?: RequestInit) => {
      const req = JSON.parse(String(init?.body)) as { type: string; cursor?: string; before?: number };
      calls.push(req);
      const scripted = script[req.type];
      if (typeof scripted === 'function') (scripted as () => never)();
      if (scripted !== undefined) return new Response(JSON.stringify(scripted), { status: 200 });
      switch (req.type) {
        case 'vaults':
          return new Response(JSON.stringify(envelope([answer(), hlp])), { status: 200 });
        case 'vault':
          return new Response(JSON.stringify(envelope(answer())), { status: 200 });
        case 'depositors':
          return new Response(
            JSON.stringify(
              req.cursor
                ? envelope([depositor(LEFT, { holding: false, value: 0, sharesRaw: '0', result: 0, resultPct: 0 })])
                : envelope(
                    [
                      depositor(A),
                      depositor(B, { value: 90, result: -10, resultPct: -0.1 }),
                      depositor(LEADER, { role: 'leader' }),
                    ],
                    NOW,
                    'p2',
                  ),
            ),
            { status: 200 },
          );
        case 'activity':
          return new Response(
            JSON.stringify(
              envelope([
                activityRow('Withdrawn', LEFT, '-50000000', NOW - 1800),
                activityRow('Deposited', B, '100000000', NOW - 7200),
                activityRow('PerformanceFeeTaken', null, null as unknown as string),
                activityRow('VaultCreated', LEADER, '1000000000', NOW - 86_400 * 2),
              ]),
            ),
            { status: 200 },
          );
        case 'fills':
          return new Response(JSON.stringify(envelope([indexerFill], NOW, req.before ? null : String(NOW * 1000))), {
            status: 200,
          });
        case 'positions':
          return new Response(
            JSON.stringify(
              envelope([
                {
                  coin: 'BTC',
                  dex: null,
                  asset: 0,
                  size: -0.08,
                  entryPx: 49_222,
                  positionValue: 3937.76,
                  unrealizedPnl: -1,
                  marginUsed: 787,
                  leverage: 5,
                  liquidationPx: 60_000,
                },
              ]),
            ),
            { status: 200 },
          );
        case 'series':
          return new Response(
            JSON.stringify(
              envelope({ vault: VAULT, metric: 'sharePrice', cadence: 'raw', points: answer().performance.sparkline }),
            ),
            { status: 200 },
          );
        case 'platform':
          return new Response(
            JSON.stringify(
              envelope({
                vaults: { total: 3, public: 1, api: 1, hyperliquid: 1, stopped: 1 },
                tvl: 1310,
                depositors: 9,
                flows: { hour: flow(0, 0, 0), day: flow(500, 120), week: flow(500, 120) },
                newVaults: { day: 0, week: 1 },
                trades: { day: 4 },
              }),
            ),
            { status: 200 },
          );
      }
      return new Response('{"error":{"code":"not_found","message":"x"}}', { status: 404 });
    }) as typeof fetch,
  });
  return { client, calls };
}

const envWith = (indexer: IndexerClient | null): ReadEnv => ({ reads, indexer });
const ctx = (indexer: IndexerClient | null = null): ReadContext => ({
  ...envWith(indexer),
  now: NOW,
  signal: new AbortController().signal,
});
const opts = (indexer: IndexerClient | null) => ({
  env: envWith(indexer),
  nowMs: NOW * 1000,
  health: new SourceHealth(),
});
const ref = { address: VAULT, kind: 'api' as const, leader: LEADER, price: 1.1 };

/* ---------------------------------------------------------------------------------------- vault record */

describe('vault record: indexer source', () => {
  it('maps {type:vault} once: history, depositor figures, flows, the money map while fresh', async () => {
    const out = await indexerVault.read(ref, ctx(fakeIndexer().client));
    expect(out.asOf).toBe(NOW);
    const r = out.data;
    expect(r.history).toHaveLength(3);
    expect(r.depositors).toEqual({ count: 7, complete: true, inProfit: 0.4, median: 0.02 });
    expect(r.flows).toEqual({ dayIn: 500, dayOut: 120, hourIn: 50, hourCount: 1 });
    expect(r.money?.rows).toHaveLength(1);
    expect(r.money?.alerts[0].until).toBe(NOW + 60);
    expect(r.money?.gas).toEqual({ hype: 0.03 });
    expect(r.gaps).toEqual({});
  });

  it('drops the "now" parts after two minutes, with their reason; an old account snapshot alone does it', () => {
    const aged = recordFromVault(answer(), NOW + INDEXER_STALE_S + 1);
    expect(aged.money).toBeNull();
    expect(aged.gaps.money).toBe('unavailable');
    expect(aged.depositors?.count).toBe(7);
    expect(recordFromVault(answer({ accountAt: NOW - INDEXER_STALE_S - 5 }), NOW).money).toBeNull();
  });

  it('hides the figures over the depositors while the record is partial, and has no money map for a native vault', () => {
    const r = recordFromVault(hlp, NOW);
    expect(r.depositors).toEqual({ count: 23_789, complete: false, inProfit: null, median: null });
    expect(r.ledger).toEqual({
      holders: 23_789,
      everDepositors: 95_413,
      unknownDeposits: { count: 1200, usd: 3_000_000 },
      complete: false,
    });
    expect(r.money).toBeNull();
    expect(r.gaps.money).toBe('hlNotGiven');
  });

  it('answers a child vault with the way to its parent, and a 404 as a miss', async () => {
    const child = fakeIndexer({
      vault: { error: { code: 'child_vault', message: 'x', parent: LEADER }, asOf: t(NOW) },
    });
    const fetchImpl = (async () =>
      new Response(JSON.stringify({ error: { code: 'child_vault', message: 'x', parent: LEADER } }), {
        status: 404,
      })) as typeof fetch;
    const out = await indexerVault.read(ref, ctx(new IndexerClient({ baseUrl: 'http://i', fetchImpl })));
    expect(out.data.parent).toBe(LEADER);
    expect(out.data.depositors).toBeNull();
    void child;
    const missing = (async () =>
      new Response('{"error":{"code":"not_found","message":"x"}}', { status: 404 })) as typeof fetch;
    await expect(
      indexerVault.read(ref, ctx(new IndexerClient({ baseUrl: 'http://i', fetchImpl: missing }))),
    ).rejects.toMatchObject({ name: 'SourceMiss' });
  });

  it('is stale after an hour: the resolver asks the direct source instead', async () => {
    const old = fakeIndexer({
      vault: envelope(answer({ asOf: NOW - INDEXER_HISTORY_STALE_S - 1 }), NOW - INDEXER_HISTORY_STALE_S - 1),
    });
    const out = await resolve(
      { name: 'vault', chain: [indexerVault, directVault], maxAgeS: INDEXER_HISTORY_STALE_S, timeoutMs: 1000 },
      ref,
      opts(old.client),
    );
    expect(out.source).toBe('direct');
    expect(out.attempts[0].outcome).toBe('stale');
  });

  it('serves nothing when the indexer is off', () => {
    expect(indexerVault.serves(ref, envWith(null))).toBe(false);
    expect(indexerVault.serves(ref, envWith(fakeIndexer().client))).toBe(true);
  });
});

describe('vault record: direct source', () => {
  it('builds our vault’s record from its event log: holders now, flows over the day and hour, no exact line or money', async () => {
    const out = await directVault.read(ref, ctx());
    const r = out.data;
    expect(out.asOf).toBe(NOW);
    expect(r.history).toBeNull();
    expect(r.gaps.history).toBe('unavailable');
    expect(r.depositors?.count).toBe(2);
    expect(r.depositors?.complete).toBe(true);
    expect(r.depositors?.inProfit).toBe(1);
    expect(r.flows).toEqual({ dayIn: 150, dayOut: 50, hourIn: 50, hourCount: 1 });
    expect(r.money).toBeNull();
  });

  it('leaves the depositor figures to load without a leader or a price to value them at', async () => {
    const r = (await directVault.read({ address: VAULT, kind: 'api' }, ctx())).data;
    expect(r.depositors).toBeNull();
    expect(r.gaps.depositors).toBe('loading');
  });

  it('builds a native vault’s record from vaultDetails: the PnL index and the capped follower figures', async () => {
    const r = (await directVault.read({ address: VAULT, kind: 'hyperliquid' }, ctx())).data;
    const figures = hyperliquidDetailFigures(details);
    expect(r.history).toEqual(figures.history);
    expect(r.depositors).toEqual({
      count: figures.depositors,
      complete: !figures.depositorsCapped,
      inProfit: figures.inProfit,
      median: null,
    });
    expect(r.gaps).toMatchObject({ flows: 'hlNotGiven', money: 'hlNotGiven' });
  });

  it('lists every vault’s record, a failed read leaving that vault’s record empty', async () => {
    const failing: DirectReads = {
      ...reads,
      history: async (v) => (v === LEADER ? Promise.reject(new Error('rpc')) : history),
    };
    const out = await directVaults.read(
      { ours: [ref, { address: LEADER, kind: 'public', leader: LEADER, price: 1 }] },
      { ...ctx(), reads: failing },
    );
    expect(out.data).toHaveLength(2);
    expect(out.data[0].depositors?.count).toBe(2);
    expect(out.data[1].gaps).toEqual({
      history: 'unavailable',
      depositors: 'unavailable',
      flows: 'unavailable',
      money: 'unavailable',
    });
  });

  it('the indexer’s list pages through {type:vaults} and maps every vault', async () => {
    const out = await indexerVaults.read({ ours: [ref] }, ctx(fakeIndexer().client));
    expect(out.data.map((r) => r.kind)).toEqual(['api', 'hyperliquid']);
    expect(out.data[1].depositors?.count).toBe(23_789);
  });
});

/* ------------------------------------------------------------------------------------------- the rows */

describe('depositors', () => {
  it('indexer: pages through the ledger with the indexer’s cursor, rows in the domain shape', async () => {
    const i = fakeIndexer();
    const first = await indexerDepositors.page({ ...ref, limit: 3 }, null, ctx(i.client));
    expect(first.next).toBe('p2');
    expect(first.rows[0]).toEqual({
      account: A,
      role: 'depositor',
      since: NOW - 86_400,
      putIn: 100,
      takenOut: 0,
      shares: 100,
      value: 110,
      result: 10,
      resultPct: 0.1,
      holding: true,
    });
    expect(first.rows[2].role).toBe('leader');
    const second = await indexerDepositors.page({ ...ref, limit: 3 }, first.next, ctx(i.client));
    expect(second.rows[0].holding).toBe(false);
    expect(second.next).toBeNull();
    expect(i.calls[1]).toMatchObject({ type: 'depositors', cursor: 'p2', limit: 3 });
  });

  it('direct: one page from the event log: the leader first, depositors by value (leavers included)', async () => {
    const page = await directDepositors.page({ ...ref, limit: 200 }, null, ctx());
    expect(page.next).toBeNull();
    expect(page.rows.map((r) => [r.account, r.role, r.holding])).toEqual([
      [LEADER, 'leader', true],
      [A, 'depositor', true],
      [B, 'depositor', true],
      [LEFT, 'depositor', false],
    ]);
    expect(page.rows[0]).toMatchObject({ putIn: 1000, takenOut: 0, shares: 1000, since: NOW - 86_400 * 2 });
    expect(page.rows[0].value).toBeCloseTo(1100, 9);
    expect(page.rows[1]).toMatchObject({ putIn: 100, takenOut: 0, shares: 100 });
    expect(page.rows[1].value).toBeCloseTo(110, 9);
    expect(page.rows[1].result).toBeCloseTo(10, 9);
    expect(page.rows[1].resultPct).toBeCloseTo(0.1, 9);
    expect(page.rows[3]).toMatchObject({ putIn: 50, takenOut: 50, value: 0, result: 0 });
  });

  it('direct: a native vault’s followers carry equity and PnL only; without a price our rows are a miss', async () => {
    const followers = [
      { user: 'Leader', vaultEquity: '10.5', allTimePnl: '1.0', daysFollowing: 9 },
      { user: A, vaultEquity: '5.0', allTimePnl: '-1.0', daysFollowing: 3 },
      { user: B, vaultEquity: '0.0', allTimePnl: '2.0', daysFollowing: 1 },
    ];
    const hl: DirectReads = {
      ...reads,
      hyperliquidVault: async () =>
        ({ ...details, followers, figures: hyperliquidDetailFigures({ ...details, followers }) }) as never,
    };
    const page = await directDepositors.page({ address: VAULT, kind: 'hyperliquid', limit: 200 }, null, {
      ...ctx(),
      reads: hl,
    });
    expect(page.rows.map((r) => [r.role, r.holding, r.value, r.result])).toEqual([
      ['leader', true, 10.5, 1],
      ['depositor', true, 5, -1],
      ['depositor', false, 0, 2],
    ]);
    expect(page.rows[1]).toMatchObject({ putIn: null, takenOut: null, shares: null, resultPct: null, since: null });
    await expect(directDepositors.page({ address: VAULT, kind: 'api', limit: 200 }, null, ctx())).rejects.toMatchObject(
      { name: 'SourceMiss' },
    );
  });

  it('the tables draw the same holders from either source: figures over the depositors, the leader listed first', async () => {
    const fromIndexer = (await indexerDepositors.page({ ...ref, limit: 3 }, null, ctx(fakeIndexer().client))).rows;
    const fromDirect = (await directDepositors.page({ ...ref, limit: 200 }, null, ctx())).rows;
    expect(holderResultsOf(fromIndexer).map((r) => r.account)).toEqual([A, B]);
    expect(holderResultsOf(fromDirect).map((r) => r.account)).toEqual([A, B]);
    expect(holderResultsOf(fromIndexer)[0]).toMatchObject({
      shares: 100,
      value: 110,
      putIn: 100,
      earned: 10,
      result: 0.1,
    });
    const roles = (rows: typeof fromIndexer) => holderRowsOf(rows).map((r) => [r.role, r.account]);
    expect(roles(fromIndexer)).toEqual([
      ['leader', LEADER],
      ['depositor', A],
      ['depositor', B],
    ]);
    expect(roles(fromDirect)).toEqual([
      ['leader', LEADER],
      ['depositor', A],
      ['depositor', B],
    ]);
  });

  it('a seed-only vault with one outside depositor lists the leader (the seed as put in) and the depositor, the platform’s fee shares last', async () => {
    const PLATFORM = feeHolders[0] ?? ('0x1000000000000000000000000000000000000009' as Address);
    const seedOnly: VaultHistory = {
      ...history,
      activity: [
        { kind: 'deposit', time: NOW - 60, account: A, amount: 10_000_000n, txHash: '0x1' },
        { kind: 'seed', time: NOW - 86_400, account: LEADER, amount: 1_000_000_000n, txHash: '0x0' },
      ],
      holderEvents: [
        { time: NOW - 86_400, kind: 'in', account: LEADER, usd: 1000 },
        { time: NOW - 86_400, kind: 'shares', from: '0x0', to: LEADER, shares: 1000 },
        { time: NOW - 60, kind: 'in', account: A, usd: 10 },
        { time: NOW - 60, kind: 'shares', from: '0x0', to: A, shares: 9 },
        // A performance fee minted to the platform: shares without a deposit.
        { time: NOW - 30, kind: 'shares', from: '0x0', to: PLATFORM, shares: 1 },
      ],
    };
    const env = { ...ctx(), reads: { ...reads, history: async () => seedOnly } };
    const page = await directDepositors.page({ ...ref, limit: 200 }, null, env);
    expect(page.rows.map((r) => r.role).slice(0, 2)).toEqual(['leader', 'depositor']);
    expect(page.rows[0]).toMatchObject({ account: LEADER, putIn: 1000, holding: true, since: NOW - 86_400 });
    expect(page.rows[0].value).toBeCloseTo(1100, 9);
    expect(page.rows[1]).toMatchObject({ account: A, putIn: 10 });
    const withPlatform = feeHolders.length > 0;
    if (withPlatform)
      expect(page.rows[2]).toMatchObject({
        account: PLATFORM.toLowerCase(),
        role: 'platform',
        putIn: 0,
        holding: true,
      });
    // The figures count the one depositor; the table lists everyone, the leader first and the platform last.
    expect(holderResultsOf(page.rows)).toHaveLength(1);
    expect(holderRowsOf(page.rows).map((r) => r.role)).toEqual(
      withPlatform ? ['leader', 'depositor', 'platform'] : ['leader', 'depositor'],
    );
    expect((await directVault.read(ref, env)).data.depositors?.count).toBe(1);
  });

  it('a cursor is bound to its source: the second page never comes from the other one', async () => {
    const i = fakeIndexer();
    const entity = {
      name: 'depositors' as const,
      chain: [indexerDepositors, directDepositors],
      maxAgeS: 3600,
      timeoutMs: 1000,
    };
    const first = await resolvePage(entity, { ...ref, limit: 3 }, null, opts(i.client));
    expect(first.source).toBe('indexer');
    expect(first.nextCursor).toEqual({ source: 'indexer', cursor: 'p2' });
    const lost = await resolvePage(entity, { ...ref, limit: 3 }, first.nextCursor, opts(null)).catch((e) => e);
    expect(lost).toMatchObject({ name: 'PagingLost', source: 'indexer' });
    const direct = await resolvePage(entity, { ...ref, limit: 3 }, null, opts(null));
    expect(direct.source).toBe('direct');
    expect(direct.nextCursor).toBeNull();
  });
});

describe('activity', () => {
  it('indexer: the vault’s own events as feed items, sizes unsigned, other rows left out', async () => {
    const page = await indexerActivity.page({ address: VAULT, limit: 50 }, null, ctx(fakeIndexer().client));
    expect(page.rows.map((a) => a.kind)).toEqual(['withdrawal', 'deposit', 'seed']);
    expect(page.rows[0]).toEqual({
      kind: 'withdrawal',
      account: LEFT,
      amount: 50_000_000n,
      time: NOW - 1800,
      txHash: '0xh',
    });
  });

  it('direct: the event log the page read, newest first, up to the limit, in one page', async () => {
    const page = await directActivity.page({ address: VAULT, limit: 2 }, null, ctx());
    expect(page.rows).toEqual(history.activity.slice(0, 2));
    expect(page.next).toBeNull();
  });
});

describe('fills', () => {
  it('both sources give the table’s Fill shape (time in ms); the indexer pages with `before`', async () => {
    const i = fakeIndexer();
    const first = await indexerFills.page({ address: VAULT, limit: 10 }, null, ctx(i.client));
    expect(first.rows[0]).toEqual({
      time: NOW * 1000,
      coin: 'BTC',
      side: 'A',
      px: 49_222,
      sz: 0.08,
      dir: 'Open Short',
      fee: 1.77,
      closedPnl: 0,
      liquidation: false,
      hash: '0xf',
    });
    expect(first.next).toBe(String(NOW * 1000));
    await indexerFills.page({ address: VAULT, limit: 10 }, first.next, ctx(i.client));
    expect(i.calls[1]).toMatchObject({ type: 'fills', before: NOW * 1000 });
    const direct = await directFills.page({ address: VAULT, limit: 10 }, null, ctx());
    expect(direct.rows[0]).toEqual(first.rows[0]);
  });
});

describe('positions, series, platform', () => {
  it('positions: the same row from the indexer’s snapshot and the live account (margin only from the indexer)', async () => {
    const viaIndexer = (await indexerPositions.read({ address: VAULT }, ctx(fakeIndexer().client))).data[0];
    const viaDirect = (await directPositions.read({ address: VAULT }, ctx())).data[0];
    expect(viaIndexer).toMatchObject({
      coin: 'BTC',
      size: -0.08,
      entryPx: 49_222,
      liquidationPx: 60_000,
      marginUsed: 787,
    });
    expect(viaIndexer.markPx).toBeCloseTo(49_222, 6);
    expect(viaDirect).toMatchObject({ coin: 'BTC', size: -0.08, markPx: 49_222, marginUsed: null });
  });

  it('series: the share price from the indexer’s exact line or from the samples; a native vault has only its PnL index', async () => {
    const exact = await indexerSeries.read({ ...ref, metric: 'sharePrice' }, ctx(fakeIndexer().client));
    expect(exact.data).toHaveLength(3);
    const sampled = await directSeries.read({ ...ref, metric: 'sharePrice' }, ctx());
    expect(sampled.data).toEqual([
      { time: NOW - 86_400 * 2, value: 1 },
      { time: NOW - 60, value: 1.1 },
    ]);
    const pnl = await directSeries.read({ address: VAULT, kind: 'hyperliquid', metric: 'pnl' }, ctx());
    expect(pnl.data).toEqual(hyperliquidDetailFigures(details).history);
    await expect(
      directSeries.read({ address: VAULT, kind: 'hyperliquid', metric: 'sharePrice' }, ctx()),
    ).rejects.toMatchObject({ name: 'SourceMiss' });
  });

  it('platform: the indexer’s totals, or the factory’s counts and TVL with the rest marked unavailable', async () => {
    const full = (await indexerPlatform.read({}, ctx(fakeIndexer().client))).data;
    expect(full).toMatchObject({ tvl: 1310, depositors: 9, vaults: { total: 3, hyperliquid: 1 }, gaps: {} });
    const direct = (await directPlatform.read({}, ctx())).data;
    expect(direct.vaults).toEqual({ total: 2, public: 1, api: 1, hyperliquid: null, stopped: 1 });
    expect(direct.tvl).toBe(1310);
    expect(direct.depositors).toBeNull();
    expect(direct.gaps).toEqual({ hyperliquid: 'unavailable', depositors: 'unavailable', flows: 'unavailable' });
  });

  it('the indexer’s transport errors are failures the resolver falls through', async () => {
    const down = fakeIndexer({
      platform: () => {
        throw new Error('ECONNREFUSED');
      },
    });
    const out = await resolve(
      { name: 'platform', chain: [indexerPlatform, directPlatform], maxAgeS: 3600, timeoutMs: 1000 },
      {},
      opts(down.client),
    );
    expect(out.source).toBe('direct');
    expect(IndexerError.name).toBe('IndexerError');
  });
});

/* --------------------------------------------------------------------------------- applying records */

const summary: VaultStats = {
  address: VAULT,
  name: 'Test',
  leader: LEADER,
  mode: 'api',
  stopped: false,
  depositsClosed: false,
  depositState: 'open',
  depositReason: null,
  tvl: 1000,
  sharePrice: 1.08,
  month: null,
  sinceLaunch: null,
  maxDrawdown: null,
  createdAt: NOW - 86_400 * 40,
  ageDays: 40,
  leaderStake: null,
  leaderStakeUsd: null,
  depositors: null,
  feeBps: 1000,
  lockupSeconds: 0,
  markets: null,
  exposureCapBps: null,
  history: [],
  flowDay: null,
  gaps: { history: 'unavailable', depositors: 'unavailable', flowDay: 'unavailable', sinceLaunch: 'unavailable' },
};

describe('withRecord', () => {
  it('leaves the summary alone without a record', () => {
    expect(withRecord(summary, null)).toBe(summary);
  });

  it('puts the indexer’s exact history, depositors and flow in and clears their gap reasons', () => {
    const out = withRecord(
      summary,
      recordFromVault({ ...answer(), now: { ...answer().now, depositors: 2, inProfit: 0.5, medianResult: 0.04 } }, NOW),
    );
    expect(out.history).toHaveLength(3);
    expect(out.sinceLaunch).toBeCloseTo(0.08, 12);
    expect(out.maxDrawdown).toBeCloseTo(0.1, 12);
    expect(out).toMatchObject({
      depositors: 2,
      depositorsCapped: false,
      inProfit: 0.5,
      flowDay: 380,
      month: null,
      tvl: 1000,
    });
    expect(out.medianResult).toBeCloseTo(0.04, 12);
    expect(out.gaps).toEqual({});
  });

  it('a direct record has no exact line, so the summary’s own history and returns stand', async () => {
    const out = withRecord(summary, (await directVault.read(ref, ctx())).data);
    expect(out.history).toEqual([]);
    expect(out.sinceLaunch).toBeNull();
    expect(out.depositors).toBe(2);
    expect(out.flowDay).toBe(100);
  });
});

describe('withHlRecord', () => {
  const capped: VaultStats = {
    ...summary,
    mode: 'hyperliquid',
    depositors: 99,
    depositorsCapped: true,
    inProfit: 0.6,
    gaps: { depositors: 'hlCapped' },
  };

  it('takes the indexer’s full count over a capped one; keeps "or more" and hides in-profit while the record is partial', () => {
    const out = withHlRecord(capped, recordFromVault(hlp, NOW));
    expect(out.depositors).toBe(23_789);
    expect(out.depositorsCapped).toBe(true);
    expect(out.inProfit).toBeNull();
    expect(out.medianResult).toBeNull();
    expect(out.gaps).toEqual({ inProfit: 'hlCapped', medianResult: 'hlCapped' });
    // The TVL is not the record’s to give: the direct figure stands (HLP’s indexer TVL is null today).
    expect(out.tvl).toBe(1000);
    const complete = withHlRecord(
      capped,
      recordFromVault(
        { ...hlp, now: { ...hlp.now, depositorsComplete: true, inProfit: 0.55, medianResult: 0.01 } },
        NOW,
      ),
    );
    expect(complete).toMatchObject({ depositorsCapped: false, inProfit: 0.55, medianResult: 0.01 });
    expect(complete.gaps).toEqual({});
  });

  it('keeps the API’s figure when it is complete and not smaller, and does nothing without a record', () => {
    const small: VaultStats = { ...summary, mode: 'hyperliquid', depositors: 30_000, depositorsCapped: false };
    expect(withHlRecord(small, recordFromVault(hlp, NOW))).toBe(small);
    expect(withHlRecord(capped, null)).toBe(capped);
    expect(withHlRecord(capped, recordFromVault(answer(), NOW))).toBe(capped);
  });
});

describe('activityItem: a stop and its reason', () => {
  const stop = (detail: Record<string, unknown>): Activity => ({
    ...activityRow('EmergencyTriggered', LEADER, '0'),
    kind: 'emergency',
    detail,
  });

  it('reads the reason from the row detail, as a number or a string', () => {
    expect(activityItem(stop({ reason: 1 }))).toMatchObject({ kind: 'emergency', account: LEADER, reason: 1 });
    expect(activityItem(stop({ reason: '3' }))?.reason).toBe(3);
  });

  it('keeps the row with a null reason when the indexer gives none', () => {
    const row = activityItem(stop({}));
    expect(row?.kind).toBe('emergency');
    expect(row?.reason).toBeNull();
  });

  it('adds no reason to other rows', () => {
    expect(activityItem(activityRow('Deposited', LEADER, '100000000'))).not.toHaveProperty('reason');
  });
});
