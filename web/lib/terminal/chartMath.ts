/** A point of the chart's measure tool: the price under the pointer and the (fractional) bar index. */
export type MeasurePoint = { price: number; bar: number };

export type Measurement = {
  /** Price change from the first point to the second, signed. */
  change: number;
  /** The same change in percent of the first price, signed. */
  pct: number;
  /** Whole candles between the points, signed (negative when the second point is earlier). */
  bars: number;
  /** The time those candles span, in seconds (always positive). */
  seconds: number;
};

/** What the ruler says between two points on a chart of `intervalSeconds` candles. */
export function measure(from: MeasurePoint, to: MeasurePoint, intervalSeconds: number): Measurement {
  const change = to.price - from.price;
  const pct = from.price ? (to.price / from.price - 1) * 100 : 0;
  const bars = Math.round(to.bar - from.bar);
  return { change, pct, bars, seconds: Math.abs(bars) * intervalSeconds };
}

/** Candle width in seconds: "1m" → 60, "4h" → 14400, "1d" → 86400, "1w" → 604800. */
export function intervalSeconds(interval: string): number {
  const match = /^(\d+)([mhdw])$/.exec(interval);
  if (!match) return 60;
  const unit = { m: 60, h: 3600, d: 86400, w: 604800 }[match[2] as 'm' | 'h' | 'd' | 'w'];
  return Number(match[1]) * unit;
}

/** Decimals that show a price change clearly: more for small prices. */
export function changeDecimals(price: number): number {
  return Math.abs(price) >= 100 ? 2 : Math.abs(price) >= 1 ? 4 : 6;
}
