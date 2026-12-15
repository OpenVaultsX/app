import type { ListedVault } from './listing';

/** How much each figure counts in the visitor's own ranking, 0..100 each. */
export type ScoreWeights = { month: number; drawdown: number; consistency: number; tvl: number };

export const DEFAULT_WEIGHTS: ScoreWeights = { month: 50, drawdown: 30, consistency: 20, tvl: 20 };

const TERMS: { key: keyof ScoreWeights; higherIsBetter: boolean }[] = [
  { key: 'month', higherIsBetter: true },
  { key: 'drawdown', higherIsBetter: false },
  { key: 'consistency', higherIsBetter: true },
  { key: 'tvl', higherIsBetter: true },
];

/**
 * Percentile rank of each value among the others (0 = worst, 1 = best), ties sharing their middle rank. A lone value
 * ranks 1. Missing values rank 0.5: neither rewarded nor punished for what we cannot see.
 */
export function percentileRanks(values: (number | null | undefined)[], higherIsBetter: boolean): number[] {
  const present = values
    .filter((value): value is number => value != null && Number.isFinite(value))
    .map((value) => (higherIsBetter ? value : -value))
    .sort((a, b) => a - b);
  const n = present.length;
  /** How many present values are below `target` (or at most `target`, with `inclusive`). */
  const countBelow = (target: number, inclusive: boolean) => {
    let lo = 0;
    let hi = n;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (present[mid] < target || (inclusive && present[mid] === target)) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  return values.map((value) => {
    if (value == null || !Number.isFinite(value)) return 0.5;
    if (n === 1) return 1;
    const v = higherIsBetter ? value : -value;
    const below = countBelow(v, false);
    const equal = countBelow(v, true) - below;
    return (below + (equal - 1) / 2) / (n - 1);
  });
}

const clampWeight = (weight: number) => (Number.isFinite(weight) ? Math.min(100, Math.max(0, weight)) : 0);

/**
 * Each vault's score 0..100: the weighted mean of its percentile ranks (among `vaults`) by 30-day return, drawdown
 * (lower is better), steadiness and TVL. All weights at zero score everyone 0, which leaves the order to TVL.
 */
export function customScores(vaults: ListedVault[], weights: ScoreWeights): number[] {
  const total = TERMS.reduce((sum, term) => sum + clampWeight(weights[term.key]), 0);
  if (total === 0) return vaults.map(() => 0);
  const sums = vaults.map(() => 0);
  for (const term of TERMS) {
    const weight = clampWeight(weights[term.key]);
    if (weight === 0) continue;
    const ranks = percentileRanks(
      vaults.map((vault) => vault[term.key] ?? null),
      term.higherIsBetter,
    );
    ranks.forEach((rank, i) => (sums[i] += weight * rank));
  }
  return sums.map((sum) => (sum / total) * 100);
}

/** The vaults with their `score` set, for the 'custom' sort. */
export function withScores(vaults: ListedVault[], weights: ScoreWeights): ListedVault[] {
  const scores = customScores(vaults, weights);
  return vaults.map((vault, i) => ({ ...vault, score: scores[i] }));
}

/** Weights read back from storage, falling back to the defaults for anything missing or malformed. */
export function parseWeights(raw: string | null): ScoreWeights {
  try {
    const parsed = raw ? (JSON.parse(raw) as Partial<Record<keyof ScoreWeights, unknown>>) : {};
    const pick = (key: keyof ScoreWeights) => {
      const value = parsed[key];
      return typeof value === 'number' && Number.isFinite(value) ? clampWeight(value) : DEFAULT_WEIGHTS[key];
    };
    return { month: pick('month'), drawdown: pick('drawdown'), consistency: pick('consistency'), tvl: pick('tvl') };
  } catch {
    return DEFAULT_WEIGHTS;
  }
}
