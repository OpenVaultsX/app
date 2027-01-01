import { formatUnits, parseUnits } from 'viem';

import { DAY, HOUR } from '@/lib/math/thresholds';
import { PRICE_DECIMALS, SHARE_DECIMALS, USDC_DECIMALS } from '@/lib/math/units';

/** Decimals of USDC, of vault shares and of share prices: one spelling in lib/math/units, shared with the indexer. */
export { PRICE_DECIMALS, SHARE_DECIMALS, USDC_DECIMALS } from '@/lib/math/units';
/** The site is in English: numbers as 1,234.56, dates day before month (12 Dec 2026). */
export const NUMBER_LOCALE = 'en-US';
export const DATE_LOCALE = 'en-GB';

/** Chain integers as plain numbers: one implementation in lib/math/units, shared with the indexer. */
export { sharesToNumber, usdcToNumber } from '@/lib/math/units';

const usdFormatter = new Intl.NumberFormat(NUMBER_LOCALE, {
  style: 'currency',
  currency: 'USD',
  maximumFractionDigits: 2,
});
const numberFormatter = new Intl.NumberFormat(NUMBER_LOCALE, { maximumFractionDigits: 4 });
const wholeUsdFormatter = new Intl.NumberFormat(NUMBER_LOCALE, {
  style: 'currency',
  currency: 'USD',
  maximumFractionDigits: 0,
});

export function formatUsd(value: bigint, decimals = USDC_DECIMALS): string {
  return usdFormatter.format(Number(formatUnits(value, decimals)));
}

export function formatShares(value: bigint): string {
  return numberFormatter.format(Number(formatUnits(value, SHARE_DECIMALS)));
}

/** Share price in USDC per share. */
export function formatSharePrice(price: bigint): string {
  return formatSharePriceValue(Number(formatUnits(price, PRICE_DECIMALS)));
}

/** A share price already as a number: "$1.0234", the four decimals the key figures and charts use. */
export function formatSharePriceValue(value: number): string {
  return `$${value.toFixed(4)}`;
}

/** An hourly funding rate (a fraction) as Hyperliquid prints it: 0.0000125 → "0.0013%". */
export function formatFundingRate(value: number): string {
  return `${(value * 100).toFixed(4)}%`;
}

const compactFormatter = new Intl.NumberFormat(NUMBER_LOCALE, {
  style: 'currency',
  currency: 'USD',
  notation: 'compact',
  maximumFractionDigits: 1,
});

/** "$41.1K", "$140M": for lists where exact cents are noise. */
export function formatCompactUsd(value: number): string {
  return value < 1_000 ? usdFormatter.format(value) : compactFormatter.format(value);
}

/** A USD amount already in dollars: "$1,204.50". */
export function formatUsdValue(value: number): string {
  return usdFormatter.format(value);
}

/** The sign of a gain or loss: "+", "−" (a true minus), or nothing for zero. */
function sign(value: number): string {
  return value > 0 ? '+' : value < 0 ? '−' : '';
}

/** A USD amount with an explicit sign, for gains and losses: "+$1,204.50" / "−$88.00", or compact "+$41.1K". */
export function formatSignedUsd(value: number, compact = false): string {
  const abs = Math.abs(value);
  return `${sign(value)}${compact ? formatCompactUsd(abs) : usdFormatter.format(abs)}`;
}

/** Whole dollars, "$1,205", where cents would be noise; or signed as a gain or loss: "+$1,205" / "−$88". */
export function formatWholeUsd(value: number, signed = false): string {
  const whole = Math.round(value);
  return `${signed ? sign(whole) : ''}${wholeUsdFormatter.format(Math.abs(whole))}`;
}

/** A fraction as a signed percent, for returns: 0.0123 → "+1.23%"; null → "—". */
export function formatSignedFraction(value: number | null, digits = 2): string {
  return value === null ? '—' : `${sign(value)}${Math.abs(value * 100).toFixed(digits)}%`;
}

/** How long ago, in the shortest unit that reads: "12 s", "4 min", "2 h", "3 d". Negative ages read as "0 s". */
export function formatAge(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  if (s < 60) return `${s} s`;
  if (s < HOUR) return `${Math.floor(s / 60)} min`;
  if (s < DAY) return `${Math.floor(s / HOUR)} h`;
  return `${Math.floor(s / DAY)} d`;
}

/** An amount of a coin (a position's size, an order's size, a balance): up to `digits` decimals, grouped. Hyperliquid
 *  sizes have at most 6 decimals (spot), so the default shows every size exactly; a USDC balance reads with 2. */
export function formatCoinAmount(value: number, digits = 6): string {
  return value.toLocaleString(NUMBER_LOCALE, { maximumFractionDigits: digits });
}

/** A moment, in ms, as the lists show it: "12 Dec, 14:03:27". */
export function formatDateTime(ms: number): string {
  return new Date(ms).toLocaleString(DATE_LOCALE, {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

/** A moment, in ms, as a date with its year: "12 Dec 2026" (a key's expiry, the day a vault was created). */
export function formatDate(ms: number): string {
  return new Date(ms).toLocaleDateString(DATE_LOCALE, { day: 'numeric', month: 'short', year: 'numeric' });
}

/** A market price as exchanges show it: fewer decimals the larger the number. */
export function formatPrice(value: number): string {
  return value.toLocaleString(NUMBER_LOCALE, { maximumFractionDigits: value >= 1000 ? 1 : value >= 1 ? 4 : 6 });
}

/** What a typed amount is in token units; empty or unreadable input is 0. */
export function parseAmount(value: string, decimals: number): bigint {
  try {
    return value ? parseUnits(value, decimals) : 0n;
  } catch {
    return 0n;
  }
}

/** Fraction to "12.4%" without a sign, for drawdowns and APR. */
export function formatFraction(value: number | null, digits = 1): string {
  return value === null ? '—' : `${(value * 100).toFixed(digits)}%`;
}

/** A fall from a peak (positive fraction) as "−12.4%"; none or zero as "—". */
export function formatDrawdown(value: number | null | undefined): string {
  return value ? `−${formatFraction(value)}` : '—';
}

/** A multiple of the vault's value: 1.234 → "1.23x"; null → "—". */
export function formatMultiple(value: number | null, digits = 2): string {
  return value === null ? '—' : `${value.toFixed(digits)}x`;
}

export function formatPct(value: number): string {
  return `${value >= 0 ? '+' : ''}${value.toFixed(2)}%`;
}

export function formatBps(bps: number): string {
  return `${(bps / 100).toFixed(bps % 100 === 0 ? 0 : 2)}%`;
}

/** Millionths (the platform entry fee's unit, 1 = 0.0001%) as a percentage with the digits it needs: 100 → "0.01%". */
export function formatPpm(ppm: number): string {
  const pct = ppm / 10_000;
  const digits = ppm % 10_000 === 0 ? 0 : ppm % 100 === 0 ? 2 : 4;
  return `${pct.toFixed(digits).replace(/(\.\d*?[1-9])0+$/, '$1')}%`;
}

export function shortAddress(address: string): string {
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

/** Unix seconds as a short day: "12 Dec". */
export function formatDay(time: number): string {
  return new Date(time * 1000).toLocaleDateString(DATE_LOCALE, { day: 'numeric', month: 'short' });
}

/** Seconds to a compact "1d 4h" / "3h 12m" / "45s" string; a zero second unit is left out ("180d", "2h"). */
export function formatDuration(seconds: number): string {
  if (seconds <= 0) return '0s';
  const d = Math.floor(seconds / DAY);
  const h = Math.floor((seconds % DAY) / HOUR);
  const m = Math.floor((seconds % HOUR) / 60);
  if (d > 0) return h ? `${d}d ${h}h` : `${d}d`;
  if (h > 0) return m ? `${h}h ${m}m` : `${h}h`;
  if (m > 0) return `${m}m`;
  return `${Math.floor(seconds)}s`;
}
