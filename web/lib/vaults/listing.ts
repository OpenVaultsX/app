import type { Address } from 'viem';

import { isDeprecatedProtocolVault } from '@/lib/math/deposits';

/** Where a listed vault lives: ours (a HyperEVM contract) or a native Hyperliquid vault. */
export type VaultSource = 'openvaults' | 'hyperliquid';

/** Labels a vault carries in the list. */
export type VaultTag = 'agent' | 'strict' | 'protocol' | 'leader' | 'stopped';

/**
 * A row of Hyperliquid's stats file: the identity and the figures the file itself carries. Returns, drawdowns and
 * the rest come from vaultDetails through the adapter (adapters/hyperliquid.ts) or from the indexer; the stats file's
 * `apr` is Hyperliquid's own method and is not shown as a return.
 */
export type ListedVault = {
  source: VaultSource;
  address: Address;
  name: string;
  leader: Address;
  tags: VaultTag[];
  /** USD. */
  tvl: number;
  /** USD made for depositors over the last 30 days, since creation and over the last day (the file's PnL windows). */
  pnlMonth: number | null;
  pnlAll: number | null;
  pnlDay: number | null;
  /** Unix seconds. */
  createdAt: number | null;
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

/** Cumulative PnL over Hyperliquid's windows (the last point of each series). */
function pnlFigures(pnls: [string, string[]][]) {
  const last = (period: string) => {
    const series = pnls.find(([name]) => name === period)?.[1];
    return series?.length ? Number(series.at(-1)) : null;
  };
  return { pnlMonth: last('month'), pnlAll: last('allTime'), pnlDay: last('day') };
}

/** Open, top-level Hyperliquid vaults that take deposits (HLP's internal strategies are children, and protocol vaults
 *  other than HLP refuse deposits; both are skipped): the stats-file half of a Hyperliquid vault's figures.
 *  adapters/hyperliquid.ts turns a row into VaultStats. */
export function fromHyperliquid(stats: HyperliquidVaultStats[]): ListedVault[] {
  return stats
    .filter(
      ({ summary }) =>
        !summary.isClosed &&
        summary.relationship.type !== 'child' &&
        !isDeprecatedProtocolVault({ kind: 'hyperliquid', address: summary.vaultAddress, leader: summary.leader }),
    )
    .map(({ pnls, summary }) => ({
      source: 'hyperliquid' as const,
      address: summary.vaultAddress,
      name: summary.name.trim() || summary.vaultAddress,
      leader: summary.leader,
      tags: [summary.relationship.type === 'parent' ? 'protocol' : 'leader'] as VaultTag[],
      tvl: Number(summary.tvl),
      ...pnlFigures(pnls),
      createdAt: Math.floor(summary.createTimeMillis / 1000),
    }));
}
