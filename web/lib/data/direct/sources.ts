import type { Address } from 'viem';

import { feeHolders } from '@/lib/config/network';
import type { HyperliquidVault } from '@/lib/hooks/useHyperliquidVault';
import type { VaultHistory } from '@/lib/hooks/useVaultHistory';
import { depositorFigures } from '@/lib/math/depositors';
import { flowWindows } from '@/lib/math/flows';
import { pnlIndex } from '@/lib/math/portfolio';
import { flowRowsOf, holderResults, type HolderResult } from '@/lib/vaults/stats';

import type {
  ActivityInput,
  DepositorsInput,
  FillsInput,
  FundingInput,
  PlatformInput,
  PositionsInput,
  SeriesInput,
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
  VaultRecord,
  VaultRef,
} from '../model';
import { SourceMiss, type DataSource, type PagedSource, type ReadContext } from '../protocol';

/**
 * The direct reads as a source for every entity: HyperEVM (the vault's event log and share-price samples), the info
 * API (vaultDetails, the account, fills, funding, portfolio) and the factory, all through `DirectReads` (../reads.ts),
 * which the hooks serve from the same cache entries the pages read anyway. The direct source always serves; what it
 * cannot know (where the money is, a native vault's put-in per depositor, the full list past Hyperliquid's 100) is
 * null with its reason, never a number in its place. Answers are as of the request: `asOf` is the request's clock.
 */

/** How long the direct reads may take: the public RPC's event-log read retries with growing pauses (2 s, 4 s, 8 s). */
export const DIRECT_TIMEOUT_MS = 45_000;

const serves = () => true;
const ours = (ref: VaultRef) => ref.kind !== 'hyperliquid';

/**
 * Every holder of the vault, valued at `price`: the leader (the seed and any later deposit), every depositor who ever
 * put USDC in (leavers included), and the platform's fee router where it holds fee shares. Null without a leader or
 * a price to value them at. The leader comes first, then depositors by value, the platform last.
 */
function ourHolders(history: VaultHistory, ref: VaultRef): { row: HolderResult; role: DepositorRow['role'] }[] | null {
  if (!ref.leader || ref.price === null || ref.price === undefined) return null;
  const leader = ref.leader.toLowerCase();
  const platform = new Set(feeHolders.map((a) => a.toLowerCase()));
  const roleOf = (account: string): DepositorRow['role'] =>
    account.toLowerCase() === leader ? 'leader' : platform.has(account.toLowerCase()) ? 'platform' : 'depositor';
  const rank: Record<DepositorRow['role'], number> = { leader: 0, depositor: 1, platform: 2 };
  return holderResults(history.holderEvents, ref.price, '', [], { left: true, unpaid: true })
    .map((row) => ({ row, role: roleOf(row.account) }))
    .sort((a, b) => rank[a.role] - rank[b.role] || b.row.value - a.row.value);
}

export const rowOfHolder = (r: HolderResult, role: DepositorRow['role'] = 'depositor'): DepositorRow => ({
  account: r.account,
  role,
  since: r.since || null,
  putIn: r.putIn,
  takenOut: r.takenOut,
  shares: r.shares,
  value: r.value,
  result: r.earned,
  resultPct: r.result,
  holding: r.shares > 1e-9,
});

/** Hyperliquid's follower list as rows: equity and all-time PnL only (it does not give what each one put in). */
export function rowsOfFollowers(followers: HyperliquidVault['followers']): DepositorRow[] {
  return followers.map((f) => ({
    account: f.user as Address,
    role: f.user === 'Leader' ? 'leader' : 'depositor',
    since: null,
    putIn: null,
    takenOut: null,
    shares: null,
    value: Number(f.vaultEquity),
    result: Number(f.allTimePnl),
    resultPct: null,
    holding: Number(f.vaultEquity) > 0,
  }));
}

/** Deposits and withdrawals over the last day and hour, from the vault's own events (lib/math/flows: the seed out). */
export function flowsOf(activity: readonly ActivityItem[], now: number): VaultRecord['flows'] {
  const w = flowWindows(flowRowsOf(activity), now);
  return { dayIn: w.day.inUsd, dayOut: w.day.outUsd, hourIn: w.hour.inUsd, hourCount: w.hour.deposits };
}

/** One of our vaults' record from its event log: depositors and flows exactly; no exact price line (the 24 samples
 *  are not a record) and no money map. */
export function ourRecord(history: VaultHistory, ref: VaultRef, now: number): VaultRecord {
  const all = ourHolders(history, ref);
  const holders = all?.filter((h) => h.role === 'depositor' && h.row.shares > 1e-9).map((h) => h.row) ?? null;
  const figures = holders ? depositorFigures(holders) : null;
  return {
    address: ref.address,
    kind: ref.kind,
    asOf: now,
    parent: null,
    figures: null,
    history: null,
    depositors: holders
      ? { count: holders.length, complete: true, inProfit: figures!.inProfit, median: figures!.median }
      : null,
    flows: flowsOf(history.activity, now),
    money: null,
    ledger: null,
    gaps: { history: 'unavailable', money: 'unavailable', ...(holders ? {} : { depositors: 'loading' as const }) },
  };
}

/** A native vault's record from vaultDetails: the PnL index and the follower figures (capped at 100). */
export function hyperliquidRecord(vault: HyperliquidVault, ref: VaultRef, now: number): VaultRecord {
  const f = vault.figures;
  return {
    address: ref.address,
    kind: 'hyperliquid',
    asOf: now,
    parent: null,
    figures: null,
    history: f.history.length ? f.history : null,
    depositors: { count: f.depositors, complete: !f.depositorsCapped, inProfit: f.inProfit, median: null },
    flows: null,
    money: null,
    ledger: null,
    gaps: { flows: 'hlNotGiven', money: 'hlNotGiven', ...(f.history.length ? {} : { history: 'noRecord' as const }) },
  };
}

const record = async (ref: VaultRef, ctx: ReadContext): Promise<VaultRecord> =>
  ours(ref)
    ? ourRecord(await ctx.reads.history(ref.address), ref, ctx.now)
    : hyperliquidRecord(await ctx.reads.hyperliquidVault(ref.address), ref, ctx.now);

/** The record of a vault whose read failed: every part null, 'unavailable'. */
const unavailable = (ref: VaultRef): VaultRecord => ({
  address: ref.address,
  kind: ref.kind,
  asOf: null,
  parent: null,
  figures: null,
  history: null,
  depositors: null,
  flows: null,
  money: null,
  ledger: null,
  gaps: { history: 'unavailable', depositors: 'unavailable', flows: 'unavailable', money: 'unavailable' },
});

export const directVaults: DataSource<VaultsInput, VaultRecord[]> = {
  id: 'direct',
  serves,
  async read(input, ctx) {
    // One vault's failed log read (the public RPC past 1000 blocks) leaves that vault's record empty, not the list.
    const records = await Promise.all(input.ours.map((ref) => record(ref, ctx).catch(() => unavailable(ref))));
    return { data: records, asOf: ctx.now };
  },
};

export const directVault: DataSource<VaultInput, VaultRecord> = {
  id: 'direct',
  serves,
  async read(input, ctx) {
    return { data: await record(input, ctx), asOf: ctx.now };
  },
};

export const directDepositors: PagedSource<DepositorsInput, DepositorRow> = {
  id: 'direct',
  serves,
  async page(input, _cursor, ctx) {
    if (ours(input)) {
      const holders = ourHolders(await ctx.reads.history(input.address), input);
      if (!holders) throw new SourceMiss('no leader or share price to value the holders at');
      return { rows: holders.map((h) => rowOfHolder(h.row, h.role)), next: null, asOf: ctx.now };
    }
    const vault = await ctx.reads.hyperliquidVault(input.address);
    return { rows: rowsOfFollowers(vault.followers), next: null, asOf: ctx.now };
  },
};

export const directActivity: PagedSource<ActivityInput, ActivityItem> = {
  id: 'direct',
  serves,
  async page(input, _cursor, ctx) {
    const history = await ctx.reads.history(input.address);
    return { rows: history.activity.slice(0, input.limit), next: null, asOf: ctx.now };
  },
};

export const directFills: PagedSource<FillsInput, Fill> = {
  id: 'direct',
  serves,
  async page(input, _cursor, ctx) {
    const fills = await ctx.reads.fills(input.address);
    return { rows: fills.slice(0, input.limit), next: null, asOf: ctx.now };
  },
};

export const directFunding: DataSource<FundingInput, FundingRow[]> = {
  id: 'direct',
  serves,
  async read(input, ctx) {
    return { data: await ctx.reads.funding(input.address, input.fromMs), asOf: ctx.now };
  },
};

export const directPositions: DataSource<PositionsInput, PositionRow[]> = {
  id: 'direct',
  serves,
  async read(input, ctx) {
    const account = await ctx.reads.account(input.address);
    return {
      data: account.positions.map((p) => ({
        coin: p.coin,
        dex: p.dex ?? null,
        size: p.size,
        entryPx: p.entryPx,
        positionValue: p.positionValue,
        unrealizedPnl: p.unrealizedPnl,
        liquidationPx: p.liquidationPx,
        leverage: p.leverage,
        markPx: p.markPx,
        marginUsed: null,
      })),
      asOf: ctx.now,
    };
  },
};

export const directSeries: DataSource<SeriesInput, Series> = {
  id: 'direct',
  serves,
  async read(input, ctx) {
    if (!ours(input)) {
      if (input.metric !== 'pnl') throw new SourceMiss(`Hyperliquid vaults have no ${input.metric}`);
      return { data: (await ctx.reads.hyperliquidVault(input.address)).figures.history, asOf: ctx.now };
    }
    const history = await ctx.reads.history(input.address);
    const points = history.points;
    switch (input.metric) {
      case 'sharePrice':
        return { data: points.map((p) => ({ time: p.time, value: p.sharePrice })), asOf: ctx.now };
      case 'nav':
      case 'tvl':
        return { data: points.map((p) => ({ time: p.time, value: p.nav })), asOf: ctx.now };
      case 'pnl': {
        // The account's PnL index (the chart's definition) where there is a portfolio; the samples' earnings elsewhere.
        const portfolio = await ctx.reads.portfolio(input.address);
        if (portfolio) return { data: pnlIndex(portfolio), asOf: ctx.now };
        return { data: points.map((p) => ({ time: p.time, value: p.earned })), asOf: ctx.now };
      }
    }
  },
};

export const directPlatform: DataSource<PlatformInput, PlatformSummary> = {
  id: 'direct',
  serves,
  async read(_input, ctx) {
    const vaults = await ctx.reads.factoryVaults();
    return {
      data: {
        vaults: {
          total: vaults.length,
          public: vaults.filter((v) => v.kind === 'public').length,
          api: vaults.filter((v) => v.kind === 'api').length,
          hyperliquid: null,
          stopped: vaults.filter((v) => v.stopped).length,
        },
        tvl: vaults.reduce((sum, v) => sum + (v.netAssets ?? 0), 0),
        depositors: null,
        flows: null,
        trades: null,
        gaps: { hyperliquid: 'unavailable', depositors: 'unavailable', flows: 'unavailable' },
      },
      asOf: ctx.now,
    };
  },
};
