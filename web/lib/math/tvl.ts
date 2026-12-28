/**
 * A native vault's value. A parent vault (HLP) keeps little on its own account and the money in its children, so its
 * TVL is its own account value plus the sum of its children's, what `vaultDetails.portfolio` reports as the vault's
 * account value (own 7.71 M + children 132.45 M = 140.16 M, live 2026-12-28; B1). While a child's value is unknown,
 * the portfolio's combined figure stands in, then the stats file's. A normal vault's TVL is its account value, else
 * the newest portfolio point, else the stats file.
 */

/** Own value plus every child's; null while the own value or any child's is unknown. */
export function parentTvl(own: number | null, children: readonly { tvl: number | null }[]): number | null {
  if (own === null || children.length === 0 || children.some((c) => c.tvl === null)) return null;
  return own + children.reduce((s, c) => s + (c.tvl ?? 0), 0);
}

export function nativeTvl(input: {
  relationship: string | null;
  /** The vault address's own account value (the node's read, else its own portfolio's last point). */
  own: number | null;
  children: readonly { tvl: number | null }[];
  /** The last point of the vault's `allTime` account value as Hyperliquid reports it (children included for a parent). */
  portfolioLast: number | null;
  /** The stats file's `summary.tvl`, when known. */
  statsTvl?: number | null;
}): number | null {
  if (input.relationship === 'parent') {
    return parentTvl(input.own, input.children) ?? input.portfolioLast ?? input.statsTvl ?? null;
  }
  return input.own ?? input.portfolioLast ?? input.statsTvl ?? null;
}
