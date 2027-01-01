/**
 * What a leader has earned, lifetime. Ours: the fee shares minted to the leader (`PerformanceFeeTaken.leaderShares`,
 * or the share transfers from holders to the leader) at the share price now. Hyperliquid's: the commission paid out
 * of every profitable withdrawal (`vaultWithdraw.delta.commission`) plus any `vaultLeaderCommission` row; the ledgers
 * of live vaults hold no `vaultLeaderCommission` rows at all (B3), so the withdrawals carry the figure.
 */

/** Fee shares valued at the share price now; null without a price. */
export const feeSharesValue = (shares: number, price: number | null): number | null =>
  price === null ? null : shares * price;

/** A Hyperliquid leader commission (0.1 for 10 %) as basis points. */
export const bpsOfFraction = (fraction: number): number => Math.round(fraction * 10_000);
