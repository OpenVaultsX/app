'use client';

import { useId, useLayoutEffect, useRef, useState, type MouseEvent } from 'react';

import { dateTicks, formatAxisPercent, formatHoverDate, niceTicks } from '@/lib/utils/chartAxis';
import { withZeroCrossings } from '@/lib/math/perfSeries';
import { formatSignedFraction } from '@/lib/utils/format';

export type Point = { time: number; value: number };

type Options = {
  points: readonly Point[];
  height?: number;
  format: (value: number, ticks: readonly number[]) => string;
  readout?: (value: number) => string;
  relative: boolean;
  zero: boolean;
  dated: boolean;
};

const FALLBACK_W = 760;
export const PAD = { l: 4, r: 62, t: 22, b: 22 };

/** The rendered width (and height) of the element, so the SVG draws in real pixels and its text stays 11px. */
function useBox<T extends Element>() {
  const ref = useRef<T>(null);
  const [box, setBox] = useState<{ w: number; h: number } | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      if (r.width > 0) setBox({ w: Math.round(r.width), h: Math.round(r.height) });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return [ref, box] as const;
}

/**
 * Everything the chart draws, in pixels of a W × H box: the series on axis values, its scales, the line and area
 * paths, the grid ticks and dates, the last value's pill. Null with fewer than two points (nothing to draw).
 */
export function chartGeometry(
  { points, format, readout, relative, zero, dated }: Omit<Options, 'height'>,
  W: number,
  H: number,
) {
  if (points.length < 2) return null;
  const base = points[0].value;
  // The line is drawn on axis values: the change from the first point in relative mode, the value otherwise.
  const toAxis = (v: number) => (relative && base !== 0 ? v / base - 1 : v);
  const raw = points.map((p) => ({ time: p.time, value: toAxis(p.value) }));
  const series = zero ? withZeroCrossings(raw) : raw;
  const values = series.map((p) => p.value);
  let lo = Math.min(...values, ...(zero ? [0] : []));
  let hi = Math.max(...values, ...(zero ? [0] : []));
  if (hi - lo < 1e-9) {
    hi += Math.abs(hi) * 0.01 + 1e-6;
    lo -= Math.abs(lo) * 0.01 + 1e-6;
  }
  const pad = (hi - lo) * 0.08;
  const top = hi + pad;
  const bottom = lo - pad;
  const ticks = niceTicks(lo, hi, H < 200 ? 3 : 4);
  const axisText = (v: number) => (relative ? formatAxisPercent(v, ticks) : format(v, ticks));
  const readText = (v: number) => (relative ? formatSignedFraction(v, 1) : (readout ?? axisText)(v));

  const t0 = series[0].time;
  const t1 = series[series.length - 1].time;
  const span = t1 - t0;
  const x = (time: number, i: number) =>
    PAD.l + (dated && t1 > t0 ? (time - t0) / (t1 - t0) : i / (series.length - 1)) * (W - PAD.l - PAD.r);
  const y = (v: number) => PAD.t + ((top - v) * (H - PAD.t - PAD.b)) / (top - bottom);
  const line = series.map((p, i) => `${i ? 'L' : 'M'}${x(p.time, i).toFixed(1)} ${y(p.value).toFixed(1)}`).join('');
  const last = values[values.length - 1];
  const up = zero ? last >= 0 : last >= values[0];
  const floor = zero ? y(0) : H - PAD.b;
  const area = `${line}L${x(t1, series.length - 1).toFixed(1)} ${floor.toFixed(1)}L${PAD.l} ${floor.toFixed(1)}Z`;
  const dates = dateTicks(t0, t1);
  const lastY = y(last);
  const pill = axisText(last);

  return { W, H, series, ticks, axisText, readText, x, y, line, area, up, floor, dates, span, lastY, pill };
}

type Geometry = NonNullable<ReturnType<typeof chartGeometry>>;

/** The point under the pointer and its read-out, kept inside the plot. */
export function hoverTip(g: Geometry, hover: number | null, dated: boolean) {
  const { series, readText, span, x, W } = g;
  const at = hover === null ? null : series[hover];
  const tip = at && hover !== null ? `${readText(at.value)}${dated ? `  ${formatHoverDate(at.time, span)}` : ''}` : '';
  const tipW = tip.length * 7 + 14;
  const tipX = at && hover !== null ? Math.min(Math.max(x(at.time, hover) - tipW / 2, PAD.l), W - PAD.r - tipW) : 0;

  return { at, tip, tipW, tipX };
}

/** The chart's box, its geometry at the box's size, and the pointer's point. */
export function useShareChart(options: Options) {
  const id = useId();
  const [hover, setHover] = useState<number | null>(null);
  const [ref, box] = useBox<HTMLDivElement>();
  const W = box?.w ?? FALLBACK_W;
  const H = options.height ?? Math.max(160, box?.h ?? 230);
  const geometry = chartGeometry(options, W, H);

  const move = (event: MouseEvent<SVGRectElement>) => {
    if (!geometry) return;
    const { series, x } = geometry;
    const r = event.currentTarget.getBoundingClientRect();
    const px = ((event.clientX - r.left) / r.width) * (W - PAD.l - PAD.r) + PAD.l;
    let best = 0;
    series.forEach((p, i) => {
      if (Math.abs(x(p.time, i) - px) < Math.abs(x(series[best].time, best) - px)) best = i;
    });
    setHover(best);
  };

  return {
    id,
    ref,
    hover,
    geometry,
    tip: geometry ? hoverTip(geometry, hover, options.dated) : { at: null, tip: '', tipW: 0, tipX: 0 },
    move,
    leave: () => setHover(null),
  };
}
