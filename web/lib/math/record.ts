import { DAY, PERIOD_DAYS, type Period } from './thresholds.ts';

/** Whole days between a creation time and `now` (unix seconds); null without a creation time. */
export function ageDays(created: number | null | undefined, now: number): number | null {
  if (created === null || created === undefined) return null;
  return Math.max(0, Math.floor((now - created) / DAY));
}

/** Whether a record of `days` covers a period (a 29-day vault has no month figure: it is "New"). */
export const hasRecord = (days: number | null | undefined, period: Period): boolean =>
  (days ?? 0) >= PERIOD_DAYS[period];
