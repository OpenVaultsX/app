import { maxDrawdown, windowDrawdown } from './drawdown.ts';
import { ageDays } from './record.ts';
import { votwOf, type Rankable } from './ranking.ts';
import { returnOver, sinceStart } from './returns.ts';
import { riskLevel, type RiskLevel } from './risk.ts';
import type { Point } from './series.ts';
import { DAY, MONTH, WEEK } from './thresholds.ts';

/**
 * The figures every vault publishes from its time-weighted line (the exact share price, or the PnL index of its
 * HyperCore account): what the indexer stores in `performance` and what the site's adapters compute on the direct
 * path, from one function so the two cannot drift.
 */
export type LineFigures = {
  day: number | null;
  week: number | null;
  month: number | null;
  /** Since the first point of the record. */
  all: number | null;
  maxDrawdown: number | null;
  monthDrawdown: number | null;
};

export function lineFigures(points: readonly Point[]): LineFigures {
  return {
    day: returnOver(points, { windowS: DAY }),
    week: returnOver(points, { windowS: WEEK }),
    month: returnOver(points, { windowS: MONTH }),
    all: sinceStart(points),
    maxDrawdown: maxDrawdown(points),
    monthDrawdown: windowDrawdown(points, MONTH),
  };
}

/** The record's age, risk level and vault-of-the-week score that follow from the line figures and the vault's facts. */
export function vaultScores(
  figures: LineFigures,
  facts: { created: number | null; now: number } & Omit<
    Rankable,
    'ageDays' | 'month' | 'monthDrawdown' | 'maxDrawdown'
  >,
): { recordDays: number | null; riskLevel: RiskLevel; votw: number | null } {
  const recordDays = ageDays(facts.created, facts.now);
  return {
    recordDays,
    riskLevel: riskLevel(figures.maxDrawdown, recordDays),
    votw: votwOf({
      ...facts,
      ageDays: recordDays,
      month: figures.month,
      monthDrawdown: figures.monthDrawdown,
      maxDrawdown: figures.maxDrawdown,
    }),
  };
}
