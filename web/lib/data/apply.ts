import type { Address } from 'viem';

import { isTestCase } from '@/lib/config/testCases';
import { maxDrawdown } from '@/lib/math/drawdown';
import { sinceStart } from '@/lib/math/returns';
import { windowFrom } from '@/lib/math/series';
import type { GapField, GapReason, HolderResult, VaultStats } from '@/lib/vaults/stats';

import type { DepositorRow, Series, VaultDetail, VaultRecord } from './model';

/**
 * Putting a record into the figures the pages already show. A record replaces a figure only where it has one; a
 * part the record lacks leaves the figure and its gap reason as the adapter set them. The same functions apply to a
 * record from either source, so the pages never ask which one answered: the direct record of one of our vaults has
 * no exact price line (`history` null) and the same depositor and flow figures the adapter computed, so applying it
 * changes nothing; the indexer's record brings the exact line, the full depositor list and the flows.
 *
 * With a healthy indexer the lists do not go through an adapter at all: `statsOf` turns a record's `figures` block
 * straight into VaultStats (the indexer ran the same `lib/math`), so no per-vault read is issued for them.
 */

/** A whole VaultStats from a record whose `figures` the indexer filled; null for a record without them (direct). */
export function statsOf(
  record: VaultRecord,
  opts: { marketLabel: (asset: number) => string; mine?: number },
): VaultStats | null {
  const f = record.figures;
  if (!f) return null;
  const hl = record.kind === 'hyperliquid';
  const complete = record.depositors?.complete ?? false;
  const gaps: Partial<Record<GapField, GapReason>> = {};
  const noRecord: GapReason = 'noRecord';
  if (hl) gaps.sharePrice = 'hlNoShares';
  for (const key of ['day', 'week', 'month'] as const) if (f.returns[key] === null) gaps[key] = noRecord;
  if (f.returns.all === null) gaps.sinceLaunch = noRecord;
  if (f.maxDrawdown === null) gaps.maxDrawdown = noRecord;
  if (f.monthDrawdown === null) gaps.monthDrawdown = noRecord;
  if (!record.history || record.history.length < 2) gaps.history = noRecord;
  if (f.leaderStake === null) gaps.leaderStake = 'unavailable';
  if (!record.depositors) gaps.depositors = 'unavailable';
  else if (!complete) {
    gaps.inProfit = 'hlCapped';
    gaps.medianResult = 'hlCapped';
  } else {
    if (record.depositors.inProfit === null) gaps.inProfit = noRecord;
    if (record.depositors.median === null) gaps.medianResult = noRecord;
  }
  if (f.feeBps === null) gaps.feeBps = 'unavailable';
  if (f.lockupSeconds === null) gaps.lockupSeconds = 'unavailable';
  if (!record.flows) gaps.flowDay = hl ? 'hlNotGiven' : 'unavailable';
  if (f.created === null) gaps.ageDays = 'unavailable';
  return {
    address: record.address,
    name: f.name,
    leader: (f.leader ?? '0x0000000000000000000000000000000000000000') as Address,
    mode: record.kind,
    relationship: f.relationship,
    stopped: f.state === 'stopped',
    depositsClosed: f.depositsClosed || f.state === 'stopped' || f.state === 'closed',
    depositState: f.depositState,
    depositReason: f.depositReason,
    tvl: f.tvl ?? 0,
    sharePrice: hl ? null : f.sharePrice,
    day: f.returns.day,
    week: f.returns.week,
    month: f.returns.month,
    sinceLaunch: f.returns.all,
    maxDrawdown: f.maxDrawdown,
    monthDrawdown: f.monthDrawdown,
    createdAt: f.created,
    ageDays: f.recordDays,
    leaderStake: f.leaderStake,
    leaderStakeUsd: f.leaderStakeUsd,
    depositors: record.depositors?.count ?? null,
    depositorsCapped: record.depositors ? !complete : undefined,
    inProfit: complete ? (record.depositors?.inProfit ?? null) : null,
    medianResult: complete ? (record.depositors?.median ?? null) : null,
    feeBps: f.feeBps,
    lockupSeconds: f.lockupSeconds,
    markets: f.markets ? f.markets.map(opts.marketLabel) : null,
    exposureCapBps: f.exposureCapBps,
    history: record.history ?? [],
    flowDay: record.flows ? record.flows.dayIn - record.flows.dayOut : null,
    pnlMonth: f.pnlMonth,
    leaderEarnedUsd: f.leaderEarnedUsd,
    votw: f.votw,
    mine: opts.mine,
    profile: f.profile,
    testCase: hl ? false : isTestCase(record.address),
    gaps,
  };
}

/** One of our vaults' card summary with its record put in: the exact share-price history and what follows from it
 *  (since launch, max drawdown), the depositor figures, the 24-hour flow. */
export function withRecord(summary: VaultStats, record: VaultRecord | null | undefined): VaultStats {
  if (!record) return summary;
  const out: VaultStats = { ...summary, gaps: { ...summary.gaps } };
  const clear = (field: keyof NonNullable<VaultStats['gaps']>) => {
    if (out.gaps) delete out.gaps[field];
  };
  if (record.history && record.history.length >= 2) {
    out.history = record.history;
    out.sinceLaunch = sinceStart(record.history);
    out.maxDrawdown = maxDrawdown(record.history);
    clear('history');
    clear('sinceLaunch');
    clear('maxDrawdown');
  }
  if (record.depositors) {
    out.depositors = record.depositors.count;
    out.depositorsCapped = !record.depositors.complete;
    clear('depositors');
    if (record.depositors.inProfit !== null) {
      out.inProfit = record.depositors.inProfit;
      clear('inProfit');
    }
    if (record.depositors.median !== null) {
      out.medianResult = record.depositors.median;
      clear('medianResult');
    }
  }
  if (record.flows) {
    out.flowDay = record.flows.dayIn - record.flows.dayOut;
    clear('flowDay');
  }
  return out;
}

/**
 * A native Hyperliquid vault's summary with its record's depositor count: the API lists at most 100 followers
 * ('hlCapped'); the indexer replays every deposit and withdrawal from the node's ledger. The count stays "or more"
 * while deposits on record name no depositor (Hyperliquid's own history before 2025-09-27), and the figures over the
 * depositors (in-profit share, median) are shown only once the record is complete: the known part is not a fair
 * sample. The API's own count stands when it is complete and not smaller (the record may start after the vault did).
 */
export function withHlRecord(summary: VaultStats, record: VaultRecord | null | undefined): VaultStats {
  const figures = record?.depositors;
  if (!record || record.kind !== 'hyperliquid' || !figures) return summary;
  if (summary.depositors !== null && !summary.depositorsCapped && summary.depositors >= figures.count) return summary;
  const out: VaultStats = { ...summary, gaps: { ...summary.gaps } };
  out.depositors = figures.count;
  out.depositorsCapped = !figures.complete;
  if (out.gaps) delete out.gaps.depositors;
  out.inProfit = figures.complete ? figures.inProfit : null;
  out.medianResult = figures.complete ? figures.median : null;
  if (out.gaps) {
    if (out.inProfit === null) out.gaps.inProfit = figures.complete ? 'hlNotGiven' : 'hlCapped';
    else delete out.gaps.inProfit;
    if (out.medianResult === null) out.gaps.medianResult = figures.complete ? 'hlNotGiven' : 'hlCapped';
    else delete out.gaps.medianResult;
  }
  return out;
}

/** The detail with an exact share-price line put in (from the first point of each period's own line); unchanged
 *  without one. */
export function enrichDetail(detail: VaultDetail, line: Series | null | undefined): VaultDetail {
  if (!line || line.length < 2) return detail;
  const byPeriod = Object.fromEntries(
    Object.entries(detail.series.byPeriod).map(([period, s]) => {
      const from = s.price?.[0]?.time ?? s.pnl[0]?.time ?? line[0].time;
      // The value at the period's left edge is carried in: a sparse line (daily samples) over 24 hours still has two
      // points, not one.
      return [period, { ...s, price: windowFrom(line, from) }];
    }),
  ) as VaultDetail['series']['byPeriod'];
  return { ...detail, series: { ...detail.series, byPeriod, priceSamples: null } };
}

/** A row of the holder tables: a HolderResult with who it is (the leader, a depositor, the platform's fee shares). */
export type HolderRow = HolderResult & { role: DepositorRow['role'] };

/** A row whose value no source has read is worth nothing in the tables (it is not holding either). */
const toHolder = (d: DepositorRow): HolderRow => ({
  role: d.role,
  account: d.account,
  shares: d.shares ?? 0,
  value: d.value ?? 0,
  putIn: d.putIn ?? 0,
  takenOut: d.takenOut ?? 0,
  since: d.since ?? 0,
  earned: d.result ?? 0,
  result: d.resultPct ?? 0,
});

/** The depositors holding shares (the leader and the platform out), largest value first: what the depositor figures
 *  (count, in-profit share, median) are computed over. */
export function holderResultsOf(rows: readonly DepositorRow[]): HolderResult[] {
  return rows
    .filter((d) => d.role === 'depositor' && d.holding && (d.putIn ?? 0) > 0)
    .map(toHolder)
    .sort((a, b) => b.value - a.value);
}

/** Every holder for the tables: the leader first, then the depositors by value, the platform's fee shares last. */
export function holderRowsOf(rows: readonly DepositorRow[]): HolderRow[] {
  const rank: Record<DepositorRow['role'], number> = { leader: 0, depositor: 1, platform: 2 };
  return rows
    .filter((d) => d.holding && (d.role !== 'depositor' || (d.putIn ?? 0) > 0))
    .map(toHolder)
    .sort((a, b) => rank[a.role] - rank[b.role] || b.value - a.value);
}
