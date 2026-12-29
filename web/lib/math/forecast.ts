/**
 * The settings that decide what a vault pays its leader, in the create form's units (USD and percent): the draft's
 * fields of these names (lib/types/vault CreateDraft). Spelled out here: lib/math imports no alias (purity.test).
 */
export type EarningTerms = {
  seedUsdc: number;
  performanceFeePct: number;
  entryFeePct: number;
  minLeaderSharePct: number;
  liquidityBufferPct: number;
};

/** What the year is worked out for. */
export type Year = {
  /** What depositors bring, in USD. */
  others: number;
  /** What trading makes on the money that is traded, in percent. */
  resultPct: number;
  /** The platform's part of the performance fee, 0 to 1. */
  platformShare: number;
};

/** The most others can bring: a deposit that would take the leader below their minimum share is refused. */
export const roomForOthers = (own: number, minSharePct: number) =>
  minSharePct > 0 ? own * (100 / minSharePct - 1) : Infinity;

/**
 * What a year brings the leader, by the vault's own rules: depositors come one after another at its start and leave at
 * its end, paying the performance fee on what they gained over all they had put in (OpenVaultQueue). An entry fee
 * raises the shares of whoever is in by then (OpenVaultStop._deposit), the leader's too, by less with every deposit.
 * What is kept in cash earns nothing. Left out: the platform's 0.01% on deposits, and what withdrawals pay for closing.
 */
export function leaderYear(terms: EarningTerms, year: Year) {
  const seed = terms.seedUsdc;
  const others = Math.min(year.others, roomForOthers(seed, terms.minLeaderSharePct));
  const grown = 1 + (year.resultPct / 100) * (1 - terms.liquidityBufferPct / 100);
  // Of every deposit the leader's shares get the entry fee times their part of the vault: dL = e * L * dN / N.
  const mine = seed > 0 ? seed * ((seed + others) / seed) ** (terms.entryFeePct / 100) : 0;
  /** What the depositors gain or lose, before the fee. */
  const profit = (seed + others - mine) * grown - others;
  /** The fee on it, and the part of that fee the platform takes. */
  const fee = (Math.max(0, profit) * terms.performanceFeePct) / 100;
  const platform = fee * year.platformShare;
  /** The vault's return: on the leader's own deposit too. */
  const rate = grown - 1;
  const own = seed * rate;
  /** What entry fees left with the leader's shares. */
  const entry = (mine - seed) * grown;
  return { others, rate, profit, fee, platform, own, entry, total: fee - platform + own + entry };
}

/** The same in whole dollars, so that the steps as written add up to the income under them. */
export function inDollars(year: ReturnType<typeof leaderYear>) {
  // Never minus zero.
  const whole = (usd: number) => Math.round(usd) || 0;
  const [profit, fee, platform, own, entry] = [year.profit, year.fee, year.platform, year.own, year.entry].map(whole);
  return { profit, fee, platform, own, entry, kept: profit - fee, income: fee - platform + own + entry };
}

/** What the example can take for the depositors' money: round amounts, further and further apart. */
export const OTHERS = [
  0, 1_000, 2_500, 5_000, 10_000, 15_000, 25_000, 35_000, 50_000, 75_000, 100_000, 125_000, 150_000, 200_000, 250_000,
  300_000, 400_000, 500_000, 600_000, 800_000, 1_000_000,
];

/** The amount at a place along that scale, from 0 at its start to 1 at its end. */
export function othersAt(place: number): number {
  const at = place * (OTHERS.length - 1);
  const [low, high] = [OTHERS[Math.floor(at)], OTHERS[Math.ceil(at)]];
  return low + (high - low) * (at % 1);
}

/** What the calculator starts from. */
export const EXAMPLE = { resultPct: 20, others: 50_000 };

/** The example's results: the same range as the landing's (TermsPreview). */
export const RESULT = { min: -30, max: 60 };
export const resultAt = (place: number) => RESULT.min + place * (RESULT.max - RESULT.min);

/** The top of the chart's scale: the first round amount the figure fits under, one that halves to a round amount too. */
export function roundTop(value: number): number {
  const ten = 10 ** Math.floor(Math.log10(Math.max(1, value)));
  return ([1, 2, 3, 4, 5, 6, 8].find((step) => value <= step * ten) ?? 10) * ten;
}
