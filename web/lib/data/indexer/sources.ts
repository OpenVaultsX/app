import type { Address } from 'viem';

import { depositState } from '@/lib/math/deposits';
import { avatarSrc } from '@/lib/types/profile';
import { stopReasonCode } from '@/lib/vaults/stopReason';

import { IndexerError, seconds } from '@/lib/indexer/client';
import type {
  Activity,
  Depositor,
  Envelope,
  Fill as IndexerFill,
  Funding,
  PlatformStats,
  Position,
  Series as IndexerSeries,
  Trade,
  Vault,
} from '@/lib/indexer/model';
import type {
  ActivityInput,
  DepositorsInput,
  FillsInput,
  FundingInput,
  PlatformInput,
  PositionsInput,
  SeriesInput,
  TradesInput,
  VaultInput,
  VaultsInput,
} from '../inputs';
import type {
  ActivityItem,
  DepositorRow,
  Fill,
  FundingRow,
  PlatformSummary,
  PositionRow,
  Series,
  TradeRow,
  VaultFigures,
  VaultRecord,
} from '../model';
import { SourceMiss, type DataSource, type PagedSource, type ReadContext, type ReadEnv } from '../protocol';
import { INDEXER_STALE_S, INDEXER_TIMEOUT_MS } from './client';

/**
 * The indexer as a source for every entity: each `read` is one (or a few paged) `POST /info` and one mapping from
 * the indexer's model (`lib/indexer/model.ts`, times in ms) to the domain (`../model.ts`, unix seconds). Nothing
 * outside this folder sees the indexer's shapes. `asOf` is when the indexer last read the part of the chain the
 * entity comes from (HyperEVM for records and depositors, HyperCore for fills and positions), so the resolver's
 * freshness rule measures the data's age, not the answer's.
 */

const serves = (_input: unknown, env: ReadEnv) => env.indexer !== null;
const client = (ctx: ReadContext) => ctx.indexer!;
const key = (address: Address) => address.toLowerCase();

/** Pages of `vaults` followed for the list (200 a page). */
const VAULT_PAGES = 5;

/** When the data behind an answer was read: the preferred chain's last good read, else the answer's own time. */
export function freshAt(envelope: Envelope<unknown>, prefer: 'evm' | 'core' = 'evm'): number | null {
  const f = envelope.freshness;
  const first = prefer === 'evm' ? f.evm : f.core;
  const second = prefer === 'evm' ? f.core : f.evm;
  return seconds(first?.okAt) ?? seconds(second?.okAt) ?? seconds(envelope.asOf);
}

/** When a vault's own record was read: its EVM facts first, then HyperCore, then nothing. */
const recordAt = (v: Vault): number | null =>
  seconds(v.status.freshness.evm?.okAt) ?? seconds(v.status.freshness.core?.okAt);

/**
 * One vault's record from `{type:'vault'}`. The "now" parts (where the money is, the queue, actions, alerts) are
 * kept only while the chain read and the account snapshot behind them are at most INDEXER_STALE_S old; the figures
 * over the depositors (in-profit share, median) only while every deposit on record names its depositor, since the
 * known part of a partial list is not a fair sample.
 */
/** The card and list figures of a `Vault`: a straight mapping, no arithmetic (the indexer ran `lib/math`). */
export function figuresOf(v: Vault): VaultFigures {
  const ov = v.openvaults;
  const hl = v.hyperliquid;
  const profile = ov?.profile;
  // An indexer from before the verdict existed answers without it: the same rule over the fields it does send.
  const verdict =
    v.status.depositState !== undefined
      ? { state: v.status.depositState, reason: v.status.depositReason ?? null }
      : depositState({
          kind: v.kind,
          address: v.address,
          leader: v.leader,
          relationship: hl?.relationship ?? null,
          isClosed: hl ? hl.isClosed : v.status.state === 'stopped',
          allowDeposits: v.status.depositsOpen,
        });
  return {
    name: v.name ?? v.address,
    leader: (v.leader as Address | null) ?? null,
    created: seconds(v.created),
    state: v.status.state,
    depositsClosed: v.status.depositsOpen === false,
    depositState: verdict.state,
    depositReason: verdict.reason,
    relationship: hl?.relationship ?? null,
    tvl: v.now.tvl,
    sharePrice: v.now.sharePrice,
    returns: { ...v.performance.return },
    maxDrawdown: v.performance.maxDrawdown,
    monthDrawdown: v.performance.monthDrawdown,
    leaderStake: v.now.leaderStake,
    leaderStakeUsd: v.now.leaderStakeUsd,
    feeBps: ov
      ? ov.performanceFeeBps
      : hl?.leaderCommission === null || hl?.leaderCommission === undefined
        ? null
        : Math.round(hl.leaderCommission * 10_000),
    lockupSeconds: ov ? ov.lockupSeconds : hl ? (hl.relationship === 'parent' ? 4 : 1) * 86_400 : null,
    markets: ov?.mode === 'strict' ? ov.markets : null,
    exposureCapBps: ov?.mode === 'strict' ? ov.maxExposureBps : null,
    pnlMonth: v.performance.pnl.month,
    leaderEarnedUsd: v.fees.leaderEarnedUsd,
    votw: v.performance.votw,
    riskLevel: v.performance.riskLevel,
    recordDays: v.performance.recordDays,
    profile:
      profile && profile.name !== ''
        ? {
            name: profile.name,
            headline: profile.headline,
            pitch: profile.pitch,
            avatar: avatarSrc(profile.avatar),
            accent: profile.accent,
          }
        : null,
  };
}

export function recordFromVault(v: Vault, now: number, fallbackAsOf: number | null = null): VaultRecord {
  const asOf = recordAt(v) ?? fallbackAsOf;
  const gaps: VaultRecord['gaps'] = {};
  const history: Series | null = v.performance.sparkline.length
    ? v.performance.sparkline.map((p) => ({ time: Math.floor(p.time.ms / 1000), value: p.value }))
    : null;
  if (!history) gaps.history = 'noRecord';
  const complete = v.now.depositorsComplete;
  const depositors =
    v.now.depositors !== null
      ? {
          count: v.now.depositors,
          complete,
          inProfit: complete ? v.now.inProfit : null,
          median: complete ? v.now.medianResult : null,
        }
      : null;
  if (!depositors) gaps.depositors = 'unavailable';
  const flows = {
    dayIn: v.flows.day.inUsd,
    dayOut: v.flows.day.outUsd,
    hourIn: v.flows.hour.inUsd,
    hourCount: v.flows.hour.deposits,
  };
  const ov = v.openvaults;
  let money: VaultRecord['money'] = null;
  if (ov) {
    const chainAt = seconds(ov.chainReadAt) ?? asOf;
    const accountAt = seconds(v.now.positions?.readAt) ?? asOf;
    const ages = [chainAt, accountAt, asOf].map((t) => (t === null ? Infinity : now - t));
    if (Math.max(...ages) <= INDEXER_STALE_S) {
      money = {
        asOf: Math.min(...[chainAt, accountAt, asOf].filter((t): t is number => t !== null)),
        rows: (v.now.money ?? []).map((m) => ({ ...m, until: m.until ? Math.floor(m.until.ms / 1000) : undefined })),
        queue: ov.queue
          ? {
              owedUsd: ov.queue.owedUsd,
              shortfallUsd: ov.queue.shortfallUsd,
              items: ov.queue.items.map((i) => ({
                id: i.id,
                owner: i.owner,
                requestedAt: Math.floor(i.requestedAt.ms / 1000),
                tried: i.tried,
                assets: i.assetsRaw,
                round: i.round,
                roundSent: i.roundSent,
              })),
            }
          : null,
        actions: ov.actions,
        alerts: ov.alerts.map((a) => ({ ...a, until: a.until ? Math.floor(a.until.ms / 1000) : undefined })),
        gas: v.now.gasHype === null ? null : { hype: v.now.gasHype },
      };
    } else gaps.money = 'unavailable';
  } else gaps.money = 'hlNotGiven';
  const ledger = v.hyperliquid?.ledger
    ? {
        holders: v.hyperliquid.ledger.holders,
        everDepositors: v.hyperliquid.ledger.everDepositors,
        unknownDeposits: v.hyperliquid.ledger.unknownDeposits,
        complete: v.hyperliquid.ledger.complete,
      }
    : null;
  return {
    address: v.address as Address,
    kind: v.kind,
    asOf,
    parent: null,
    figures: figuresOf(v),
    history,
    depositors,
    flows,
    money,
    ledger,
    gaps,
  };
}

/** The record of a child vault (an internal strategy): nothing but the way to its parent. */
export const childRecord = (address: Address, kind: VaultRecord['kind'], parent: string | null): VaultRecord => ({
  address,
  kind,
  asOf: null,
  parent,
  figures: null,
  history: null,
  depositors: null,
  flows: null,
  money: null,
  ledger: null,
  gaps: { history: 'unavailable', depositors: 'unavailable', flows: 'unavailable', money: 'unavailable' },
});

export function depositorRow(d: Depositor): DepositorRow {
  return {
    account: d.address as Address,
    role: d.role,
    since: seconds(d.since),
    putIn: d.flowsSource === null ? null : d.putIn,
    takenOut: d.flowsSource === null ? null : d.takenOut,
    shares: d.sharesRaw === null ? null : Number(d.sharesRaw) / 1e18,
    value: d.value,
    result: d.flowsSource === null ? null : d.result,
    resultPct: d.resultPct,
    holding: d.holding,
  };
}

/** The vault's own events as the feed shows them; rows of other kinds (fees, CoreWriter actions) are left out. */
const FLOW_TYPES: Record<string, ActivityItem['kind']> = {
  VaultCreated: 'seed',
  Deposited: 'deposit',
  Withdrawn: 'withdrawal',
  WithdrawalPaid: 'paid',
  EmergencyTriggered: 'emergency',
};

export function activityItem(a: Activity): ActivityItem | null {
  const kind = FLOW_TYPES[a.type];
  if (!kind || a.chain !== 'hyperevm' || !a.account) return null;
  // The indexer signs amounts from the vault's side (− for money out); the feed shows sizes.
  const raw = BigInt(a.usdRaw ?? '0');
  return {
    kind,
    account: a.account as Address,
    amount: raw < 0n ? -raw : raw,
    time: Math.floor(a.time.ms / 1000),
    txHash: a.hash,
    // A stop's reason where the indexer's row carries the event's arguments; absent, the page says only "Stopped".
    ...(kind === 'emergency' ? { reason: stopReasonCode(a.detail?.reason) } : {}),
  };
}

export const fillOf = (f: IndexerFill): Fill => ({
  time: f.time.ms,
  coin: f.coin,
  side: f.side,
  px: f.px,
  sz: f.sz,
  dir: f.dir,
  fee: f.fee,
  closedPnl: f.closedPnl,
  liquidation: f.dir.startsWith('Liquidation'),
  hash: f.hash,
});

export const fundingRow = (f: Funding): FundingRow => ({
  time: f.time.ms,
  coin: f.coin,
  usdc: f.usdc,
  szi: f.szi,
  rate: f.rate,
});

export const positionRow = (p: Position): PositionRow => ({
  coin: p.coin,
  dex: p.dex,
  size: p.size,
  entryPx: p.entryPx,
  positionValue: p.positionValue,
  unrealizedPnl: p.unrealizedPnl,
  liquidationPx: p.liquidationPx,
  leverage: p.leverage,
  markPx: p.size !== 0 ? Math.abs(p.positionValue / p.size) : p.entryPx,
  marginUsed: p.marginUsed,
});

export const seriesOf = (s: IndexerSeries): Series =>
  s.points.map((p) => ({ time: Math.floor(p.time.ms / 1000), value: p.value }));

export const platformOf = (p: PlatformStats): PlatformSummary => ({
  vaults: p.vaults,
  tvl: p.tvl,
  depositors: p.depositors,
  flows: p.flows,
  // An indexer from before the trades feed answers without the count.
  trades: p.trades ?? null,
  gaps: {},
});

export const tradeRow = (t: Trade): TradeRow => ({
  id: t.id,
  vault: t.vault as Address,
  vaultName: t.vaultName,
  vaultKind: t.vaultKind,
  time: Math.floor(t.time.ms / 1000),
  lastTime: Math.floor(t.lastTime.ms / 1000),
  updatedMs: t.updated.ms,
  coin: t.coin,
  dex: t.dex,
  side: t.side,
  dir: t.dir,
  class: t.class,
  sz: t.sz,
  notionalUsd: t.notionalUsd,
  avgPx: t.avgPx,
  fills: t.fills,
  closedPnl: t.closedPnl,
  feeUsd: t.feeUsd,
  tvlUsd: t.tvlUsd,
  fraction: t.fraction,
  large: t.large,
  liquidation: t.liquidation,
  twap: t.twap,
  hash: t.hash,
  partial: t.partial,
});

/* --------------------------------------------------------------------------------------------- sources */

export const indexerVaults: DataSource<VaultsInput, VaultRecord[]> = {
  id: 'indexer',
  timeoutMs: INDEXER_TIMEOUT_MS * VAULT_PAGES,
  serves,
  async read(_input, ctx) {
    const out: VaultRecord[] = [];
    let cursor: string | undefined;
    let asOf: number | null = null;
    for (let page = 0; page < VAULT_PAGES; page++) {
      const res = await client(ctx).vaults({ limit: 200, cursor }, ctx.signal);
      asOf = freshAt(res);
      out.push(...res.data.map((v) => recordFromVault(v, ctx.now, asOf)));
      if (!res.next) break;
      cursor = res.next;
    }
    return { data: out, asOf };
  },
};

export const indexerVault: DataSource<VaultInput, VaultRecord> = {
  id: 'indexer',
  timeoutMs: INDEXER_TIMEOUT_MS,
  serves,
  async read(input, ctx) {
    try {
      const res = await client(ctx).vault(key(input.address), ctx.signal);
      const record = recordFromVault(res.data, ctx.now, freshAt(res));
      return { data: record, asOf: record.asOf ?? freshAt(res) };
    } catch (err) {
      if (err instanceof IndexerError && err.code === 'child_vault')
        return { data: childRecord(input.address, input.kind, err.parent), asOf: ctx.now };
      if (err instanceof IndexerError && err.status === 404) throw new SourceMiss(err.code);
      throw err;
    }
  },
};

export const indexerDepositors: PagedSource<DepositorsInput, DepositorRow> = {
  id: 'indexer',
  timeoutMs: INDEXER_TIMEOUT_MS,
  serves,
  async page(input, cursor, ctx) {
    const res = await client(ctx).depositors(
      key(input.address),
      { limit: input.limit, cursor: cursor ?? undefined },
      ctx.signal,
    );
    return { rows: res.data.map(depositorRow), next: res.next, asOf: freshAt(res) };
  },
};

export const indexerActivity: PagedSource<ActivityInput, ActivityItem> = {
  id: 'indexer',
  timeoutMs: INDEXER_TIMEOUT_MS,
  serves,
  async page(input, cursor, ctx) {
    const res = await client(ctx).activity(
      key(input.address),
      { limit: input.limit, cursor: cursor ?? undefined },
      ctx.signal,
    );
    return { rows: res.data.flatMap((a) => activityItem(a) ?? []), next: res.next, asOf: freshAt(res) };
  },
};

export const indexerFills: PagedSource<FillsInput, Fill> = {
  id: 'indexer',
  timeoutMs: INDEXER_TIMEOUT_MS,
  serves,
  async page(input, cursor, ctx) {
    const before = cursor === null ? undefined : Number(cursor);
    const res = await client(ctx).fills(key(input.address), { limit: input.limit, before }, ctx.signal);
    return { rows: res.data.map(fillOf), next: res.next, asOf: freshAt(res, 'core') };
  },
};

export const indexerFunding: DataSource<FundingInput, FundingRow[]> = {
  id: 'indexer',
  timeoutMs: INDEXER_TIMEOUT_MS,
  serves,
  async read(input, ctx) {
    const res = await client(ctx).funding(key(input.address), { from: input.fromMs }, ctx.signal);
    return { data: res.data.map(fundingRow), asOf: freshAt(res, 'core') };
  },
};

export const indexerPositions: DataSource<PositionsInput, PositionRow[]> = {
  id: 'indexer',
  timeoutMs: INDEXER_TIMEOUT_MS,
  serves,
  async read(input, ctx) {
    const res = await client(ctx).positions(key(input.address), ctx.signal);
    return { data: res.data.map(positionRow), asOf: freshAt(res, 'core') };
  },
};

export const indexerSeries: DataSource<SeriesInput, Series> = {
  id: 'indexer',
  timeoutMs: INDEXER_TIMEOUT_MS,
  serves,
  async read(input, ctx) {
    try {
      const res = await client(ctx).series(key(input.address), input.metric, {}, ctx.signal);
      return { data: seriesOf(res.data), asOf: freshAt(res) };
    } catch (err) {
      if (err instanceof IndexerError && (err.status === 404 || err.code === 'bad_request'))
        throw new SourceMiss(err.code);
      throw err;
    }
  },
};

/** Trades newest first; the indexer is the only source (a direct read could not apply the rule: no TVL at the time,
 *  one `userFills` call per vault per visitor). Without it the entity is unserved and the blocks are not rendered. */
export const indexerTrades: PagedSource<TradesInput, TradeRow> = {
  id: 'indexer',
  timeoutMs: INDEXER_TIMEOUT_MS,
  serves,
  async page(input, cursor, ctx) {
    const res = await client(ctx).trades(
      {
        limit: input.limit,
        vault: input.vault ? key(input.vault) : undefined,
        all: input.all,
        perVault: input.perVault,
        cursor: cursor ?? undefined,
      },
      ctx.signal,
    );
    return { rows: res.data.map(tradeRow), next: res.next, asOf: freshAt(res, 'core') };
  },
};

export const indexerPlatform: DataSource<PlatformInput, PlatformSummary> = {
  id: 'indexer',
  timeoutMs: INDEXER_TIMEOUT_MS,
  serves,
  async read(_input, ctx) {
    const res = await client(ctx).platform(ctx.signal);
    return { data: platformOf(res.data), asOf: freshAt(res) };
  },
};
