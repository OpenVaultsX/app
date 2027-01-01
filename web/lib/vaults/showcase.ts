import { maxDrawdown } from '@/lib/math/drawdown';
import { returnOver } from '@/lib/math/returns';
import { toPoints, type HistoryPoint } from '@/lib/math/series';
import { DAY, MONTH } from '@/lib/math/thresholds';
import { usdcToNumber } from '@/lib/math/units';

/**
 * The figures a vault's showcase can show, computed the way the vault page computes them (VaultHeader, HeroFigures,
 * KeyTerms) from the same reads. Never from VaultProfileRegistry: the leader writes the text, not these. Null: not known
 * (still loading, or the vault is too empty for a return to mean anything).
 */
export type ShowcaseNumbers = {
  /** Share price change over the last 30 days, as a fraction; null under 30 days of record. */
  return30d: number | null;
  /** USDC the vault made for its holders since creation (deposits and withdrawals excluded). */
  pnl: number | null;
  /** Net assets, USDC (HyperEVM cash plus the HyperCore account, less what is owed). */
  value: number | null;
  /** Addresses holding shares (the leader and the platform's fee shares included), as on the vault page. */
  depositors: number | null;
  /** The leader's shares over all shares, as a fraction. */
  leaderStake: number | null;
  /** The leader's committed minimum share, as a fraction (0: none). */
  minLeaderShare: number;
  /** Largest peak-to-trough fall of the share price, as a fraction. */
  drawdown: number | null;
  /** Days between the first and the last history point. */
  historyDays: number | null;
};

export function showcaseNumbers(input: {
  points: HistoryPoint[] | undefined;
  netAssets: bigint | null;
  empty: boolean;
  depositors: number | undefined;
  leaderShares: bigint | undefined;
  totalSupply: bigint;
  minLeaderShareBps: number;
}): ShowcaseNumbers {
  const points = input.empty ? [] : (input.points ?? []);
  const known = input.points !== undefined;
  return {
    return30d: input.empty ? null : returnOver(toPoints(points), { windowS: MONTH }),
    pnl: known && points.length ? (points.at(-1)?.earned ?? null) : null,
    value: input.netAssets === null ? null : usdcToNumber(input.netAssets),
    depositors: input.depositors ?? null,
    leaderStake:
      input.leaderShares === undefined || input.totalSupply === 0n
        ? null
        : Number((input.leaderShares * 1_000_000n) / input.totalSupply) / 1_000_000,
    minLeaderShare: input.minLeaderShareBps / 10_000,
    drawdown: known && points.length ? maxDrawdown(toPoints(points)) : null,
    historyDays:
      input.points && input.points.length >= 2
        ? (input.points[input.points.length - 1].time - input.points[0].time) / DAY
        : null,
  };
}
