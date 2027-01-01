import { DAY } from '@/lib/math/thresholds';

import { DATE_LOCALE, NUMBER_LOCALE } from './format';

/**
 * Axis helpers for the history charts (ShareChart): round tick values, percent and dollar labels, and dates whose
 * format fits the span they cover.
 */

/** Spans longer than this label the axis with month and year instead of day and month. */
export const LONG_SPAN = 180 * DAY;

/**
 * Round tick values inside [lo, hi]: multiples of the smallest step of 1, 2, 2.5 or 5 × 10^k that gives at most
 * `max` ticks. Zero is a multiple of every step, so a range across zero always has a tick at zero.
 */
export function niceTicks(lo: number, hi: number, max = 4): number[] {
  if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi < lo) return [];
  if (hi - lo < 1e-12) return [lo];
  let exp = Math.floor(Math.log10((hi - lo) / max)) - 1;
  for (let guard = 0; guard < 8; guard++, exp++) {
    for (const m of [1, 2, 2.5, 5]) {
      const step = m * 10 ** exp;
      const first = Math.ceil(lo / step - 1e-9);
      const last = Math.floor(hi / step + 1e-9);
      if (last - first + 1 <= max) {
        return Array.from({ length: last - first + 1 }, (_, i) => clean((first + i) * step));
      }
    }
  }
  return [lo, hi];
}

/** Drops floating-point dust (0.30000000000000004 → 0.3) and negative zero. */
const clean = (value: number) => Number(value.toPrecision(12)) || 0;

/** Decimals a step needs to print exactly, at most 3 ("2.5" → 1). */
function decimalsOf(step: number): number {
  for (let d = 0; d < 3; d++) {
    const scaled = step * 10 ** d;
    if (Math.abs(Math.round(scaled) - scaled) < 1e-9) return d;
  }
  return 3;
}

/** The step between ticks (the first gap; 0 for a single tick). */
const stepOf = (ticks: readonly number[]) => (ticks.length > 1 ? Math.abs(ticks[1] - ticks[0]) : 0);

/** A change from the start as an axis label: 0.24 → "+24%", −0.05 → "−5%", 0 → "0%", with as many decimals as the
 *  tick step needs (a 2.5% step prints "+2.5%"). */
export function formatAxisPercent(change: number, ticks: readonly number[] = []): string {
  const digits = decimalsOf(clean(stepOf(ticks) * 100));
  const abs = Math.abs(change * 100);
  const text = abs.toLocaleString(NUMBER_LOCALE, { minimumFractionDigits: digits, maximumFractionDigits: digits });
  if (Number(text.replace(/,/g, '')) === 0) return '0%';
  return `${change > 0 ? '+' : '−'}${text}%`;
}

const compactUsd = new Intl.NumberFormat(NUMBER_LOCALE, {
  style: 'currency',
  currency: 'USD',
  notation: 'compact',
  minimumFractionDigits: 0,
  maximumFractionDigits: 1,
});
const wholeUsd = new Intl.NumberFormat(NUMBER_LOCALE, {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 0,
  maximumFractionDigits: 0,
});

/** Dollars as an axis label: "$12K", "$1.2M", "$850"; `signed` adds "+" / "−" (PnL), else a loss shows "−$5K". */
export function formatAxisUsd(value: number, signed = false): string {
  const abs = Math.abs(value);
  const body = abs < 1_000 ? wholeUsd.format(abs) : compactUsd.format(abs);
  if (body === '$0') return '$0';
  return `${value < 0 ? '−' : signed && value > 0 ? '+' : ''}${body}`;
}

/** An axis date: "23 Nov" within LONG_SPAN, else "Nov 2023" (a two-digit year read like a day). */
export function formatAxisDate(time: number, span: number): string {
  return new Date(time * 1000).toLocaleDateString(
    DATE_LOCALE,
    span > LONG_SPAN ? { month: 'short', year: 'numeric' } : { day: 'numeric', month: 'short' },
  );
}

/** The date in a chart's hover read-out: "23 Nov", with the year on long spans ("23 Nov 2023"). */
export function formatHoverDate(time: number, span: number): string {
  return new Date(time * 1000).toLocaleDateString(
    DATE_LOCALE,
    span > LONG_SPAN ? { day: 'numeric', month: 'short', year: 'numeric' } : { day: 'numeric', month: 'short' },
  );
}

/**
 * Four axis dates evenly spaced in time. The line's x is time, so picking the dates by point index bunched them where
 * samples are dense (Hyperliquid's: a week apart, then hours apart in the last days) and the labels overlapped.
 */
export function dateTicks(t0: number, t1: number): number[] {
  return t1 > t0 ? [0, 1, 2, 3].map((k) => Math.round(t0 + ((t1 - t0) * k) / 3)) : [t0];
}
