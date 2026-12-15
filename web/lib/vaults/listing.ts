import type { Address } from 'viem';

/** Where a listed vault lives: ours (a HyperEVM contract) or a native Hyperliquid vault. */
export type VaultSource = 'openvaults' | 'hyperliquid';

/** Labels a vault can carry in the list; each one is also a filter. */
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
  /** The visitor's own score (0..100) under the 'custom' sort. */
  score?: number | null;
};

export type SortKey =
  | 'tvl'
  | 'month'
  | 'week'
  | 'apr'
  | 'pnlMonth'
  | 'pnlAll'
  | 'pnlDay'
  | 'drawdown'
  | 'consistency'
  | 'age'
  | 'riskAdjusted'
  | 'pnlPerValue'
  | 'followers'
  | 'leaderShare'
  | 'custom';

/** Sorts that rank by details loaded per vault (only the top of the list has them). */
export const DETAIL_SORTS: readonly SortKey[] = ['followers', 'leaderShare'];

/** 30-day return per unit of 30-day drawdown; drawdowns under 1% count as 1% so calm vaults do not divide by ~0. */
export function riskAdjusted(vault: ListedVault): number | null {
  if (vault.month == null || vault.drawdown == null) return null;
  return vault.month / Math.max(vault.drawdown, 0.01);
}

/** USD made over 30 days per USD now in the vault. */
export function pnlPerValue(vault: ListedVault): number | null {
  if (vault.pnlMonth == null || !(vault.tvl > 0)) return null;
  return vault.pnlMonth / vault.tvl;
}

/** The figure a vault is ranked by under `key` (before direction); null when it has none. */
export function sortValue(vault: ListedVault, key: SortKey): number | null {
  switch (key) {
    case 'age':
      return vault.createdAt;
    case 'riskAdjusted':
      return riskAdjusted(vault);
    case 'pnlPerValue':
      return pnlPerValue(vault);
    case 'custom':
      return vault.score ?? null;
    default:
      return vault[key] ?? null;
  }
}

export type ListFilter = {
  sources: readonly VaultSource[];
  tags: readonly VaultTag[];
  query: string;
  /** Hides Hyperliquid's vaults below this TVL (USD). Ours always show: a new vault starts small. */
  minTvl: number;
};

/** A vault passes when its source is selected, it has every selected tag, and its name or address matches. */
export function filterVaults(vaults: ListedVault[], filter: ListFilter): ListedVault[] {
  const query = filter.query.trim().toLowerCase();
  return vaults.filter(
    (vault) =>
      filter.sources.includes(vault.source) &&
      filter.tags.every((tag) => vault.tags.includes(tag)) &&
      (vault.source !== 'hyperliquid' || vault.tvl >= filter.minTvl) &&
      (!query ||
        vault.name.toLowerCase().includes(query) ||
        vault.address.toLowerCase().includes(query) ||
        vault.leader.toLowerCase().includes(query)),
  );
}

/** Sorts descending by default; vaults without the value go last either way. Ties go to the larger vault. */
export function sortVaults(vaults: ListedVault[], key: SortKey, ascending = false): ListedVault[] {
  const value = (vault: ListedVault): number | null => {
    const raw = sortValue(vault, key);
    // "Descending" means newest (latest creation time) and calmest (smallest drawdown) first.
    return raw !== null && key === 'drawdown' ? -raw : raw;
  };
  return [...vaults].sort((a, b) => {
    const x = value(a);
    const y = value(b);
    if (x === null && y === null) return 0;
    if (x === null) return 1;
    if (y === null) return -1;
    if (x === y) return b.tvl - a.tvl;
    return ascending ? x - y : y - x;
  });
}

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
    // The month's PnL on top of the value it started from approximates the vault's value through the month.
    ...pathFigures(month.length ? month.map((pnl) => tvl - month[month.length - 1] + pnl) : []),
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
      // Hyperliquid's APR is the 30-day return scaled to a year without compounding.
      month: Number.isFinite(apr) ? (apr * 30) / 365 : null,
      apr: Number.isFinite(apr) ? apr : null,
      ...pnlFigures(pnls, Number(summary.tvl)),
      createdAt: Math.floor(summary.createTimeMillis / 1000),
      spark: (pnls.find(([period]) => period === 'month')?.[1] ?? []).map(Number),
    }));
}
