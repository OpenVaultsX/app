/**
 * The leader's own part of the vault, as a fraction of it (0..1). Ours: the leader's shares over every share
 * (`balanceOf(leader) / totalSupply`), or the leader's share value over the vault's net assets where only values
 * are known; Hyperliquid's: `vaultDetails.leaderFraction`, copied.
 */

/** Shares over supply; null without a supply. */
export function leaderStake(leaderShares: number | bigint, totalSupply: number | bigint): number | null {
  if (typeof leaderShares === 'bigint' && typeof totalSupply === 'bigint') {
    return totalSupply > 0n ? Number((leaderShares * 1_000_000_000n) / totalSupply) / 1e9 : null;
  }
  const supply = Number(totalSupply);
  return supply > 0 ? Math.min(1, Number(leaderShares) / supply) : null;
}

/** The leader's value over the vault's value, at most 1; null without a vault value. */
export const stakeOfValue = (leaderValue: number, tvl: number | null): number | null =>
  tvl !== null && tvl > 0 ? Math.min(1, leaderValue / tvl) : null;
