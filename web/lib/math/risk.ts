import { RISK_STEPS } from './thresholds.ts';

/** Risk level 0 (no record yet) to 4, from the worst fall from a peak: under 5 % low, under 12 % medium, under 25 %
 *  high, otherwise very high. */
export type RiskLevel = 0 | 1 | 2 | 3 | 4;

export function riskLevel(maxDrawdown: number | null | undefined, ageDays: number | null | undefined): RiskLevel {
  if (!ageDays || maxDrawdown === null || maxDrawdown === undefined || maxDrawdown <= 0) return 0;
  return maxDrawdown < RISK_STEPS[0] ? 1 : maxDrawdown < RISK_STEPS[1] ? 2 : maxDrawdown < RISK_STEPS[2] ? 3 : 4;
}
