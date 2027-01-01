import { ratioOf, type Series } from '@/lib/math/perfSeries';

/**
 * The factsheet's share-price figure: the contract's price now (else the line's last point) and its change over the
 * chart's 24-hour share-price line, measured to the price now. Null where neither is known.
 */
export function sharePriceFigure(
  priceNow: number | null,
  day: Series | undefined,
): { value: number | null; dayChange: number | null } {
  const line = day ?? [];
  const value = priceNow ?? line.at(-1)?.value ?? null;
  if (value === null || line.length === 0) return { value, dayChange: null };
  const last = line.at(-1)!;
  const upToNow = last.value === value ? line : [...line, { time: last.time, value }];
  return { value, dayChange: ratioOf(upToNow) };
}
