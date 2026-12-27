import type { Address } from 'viem';

/** Where a listed vault lives: ours (a HyperEVM contract) or a native Hyperliquid vault. */
export type VaultSource = 'openvaults' | 'hyperliquid';

/** Labels a vault carries in the list. */
export type VaultTag = 'agent' | 'strict' | 'protocol' | 'leader' | 'stopped';

export type ListedVault = {
  source: VaultSource;
  address: Address;
  name: string;
  leader: Address;
  tags: VaultTag[];
  /** USD. */
  tvl: number;
  /** Fraction, e.g. 0.05 for +5%. */
  month: number | null;
  apr: number | null;
  /** Fraction over the last 7 days. */
  week: number | null;
  /** USD made for depositors over the last 30 days and since creation. */
  pnlMonth: number | null;
  pnlAll: number | null;
  pnlDay?: number | null;
  /** Largest fall from a peak over the last 30 days, as a fraction of that peak (0.12 = −12%). */
  drawdown?: number | null;
  /** Share of the 30-day intervals in which the vault gained (0..1). */
  consistency?: number | null;
  /** Unix seconds. */
  createdAt: number | null;
  /** Evenly spaced values for the sparkline: share price for ours, cumulative PnL for Hyperliquid vaults. */
  spark: number[];
  /** USD the connected wallet has in it, when any. */
  mine?: number;
  /** The contract would refuse a deposit now (stopped, or the leader at their minimum share). */
  depositsClosed?: boolean;
  /** Depositor count, when loaded. Hyperliquid lists at most 100 followers, so `followersCapped` means "100 or more". */
  followers?: number | null;
  followersCapped?: boolean;
  /** The leader's own part of the vault (0..1) and their cut of profits (0..1), when loaded. */
  leaderShare?: number | null;
  leaderFee?: number | null;
};

/** One entry of https://stats-data.hyperliquid.xyz/<Network>/vaults, the list app.hyperliquid.xyz itself loads. */
export type HyperliquidVaultStats = {
  apr: number;
  pnls: [string, string[]][];
  summary: {
    name: string;
    vaultAddress: Address;
    leader: Address;
    tvl: string;
    isClosed: boolean;
    relationship: { type: 'normal' | 'parent' | 'child' };
    createTimeMillis: number;
  };
};

/** Drawdown and consistency of a value path (equally spaced samples). */
export function pathFigures(values: number[]): { drawdown: number | null; consistency: number | null } {
  // A flat path (no trading) has no drawdown or consistency to speak of: it must not top the 'calmest' list.
  if (values.length < 2 || Math.max(...values) === Math.min(...values)) return { drawdown: null, consistency: null };
  let peak = values[0];
  let drawdown = 0;
  let ups = 0;
  for (let i = 1; i < values.length; i++) {
    peak = Math.max(peak, values[i]);
    if (peak > 0) drawdown = Math.max(drawdown, (peak - values[i]) / peak);
    if (values[i] > values[i - 1]) ups++;
  }
  return { drawdown, consistency: ups / (values.length - 1) };
}

/** A Hyperliquid vault's value through the month, approximated as today's TVL less the month's PnL plus the PnL so far
 *  (`pnl`: the cumulative month PnL series). */
export const monthValues = (pnl: readonly number[], tvl: number): number[] =>
  pnl.length ? pnl.map((p) => tvl - pnl[pnl.length - 1] + p) : [];

/** Hyperliquid's APR is the 30-day return scaled to a year without compounding: back to the 30-day return. */
export const monthFromApr = (apr: number): number | null => (Number.isFinite(apr) ? (apr * 30) / 365 : null);

/** Cumulative PnL over Hyperliquid's windows (the last point of each series), and the 7-day return it implies. */
function pnlFigures(pnls: [string, string[]][], tvl: number) {
  const last = (period: string) => {
    const series = pnls.find(([name]) => name === period)?.[1];
    return series?.length ? Number(series.at(-1)) : null;
  };
  const week = last('week');
  const start = week === null ? 0 : tvl - week;
  const month = (pnls.find(([name]) => name === 'month')?.[1] ?? []).map(Number);
  return {
    week: week !== null && start > 0 ? week / start : null,
    pnlMonth: last('month'),
    pnlAll: last('allTime'),
    pnlDay: last('day'),
    ...pathFigures(monthValues(month, tvl)),
  };
}

/** Open, top-level Hyperliquid vaults (HLP's internal strategies are children and are skipped). */
export function fromHyperliquid(stats: HyperliquidVaultStats[]): ListedVault[] {
  return stats
    .filter(({ summary }) => !summary.isClosed && summary.relationship.type !== 'child')
    .map(({ apr, pnls, summary }) => ({
      source: 'hyperliquid' as const,
      address: summary.vaultAddress,
      name: summary.name.trim() || summary.vaultAddress,
      leader: summary.leader,
      tags: [summary.relationship.type === 'parent' ? 'protocol' : 'leader'] as VaultTag[],
      tvl: Number(summary.tvl),
      month: monthFromApr(apr),
      apr: Number.isFinite(apr) ? apr : null,
      ...pnlFigures(pnls, Number(summary.tvl)),
      createdAt: Math.floor(summary.createTimeMillis / 1000),
      spark: (pnls.find(([period]) => period === 'month')?.[1] ?? []).map(Number),
    }));
}
