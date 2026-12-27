'use client';

import React, { useId, useLayoutEffect, useRef, useState } from 'react';
import clsx from 'clsx';

import { dateTicks, formatAxisDate, formatAxisPercent, formatHoverDate, niceTicks } from '@/lib/utils/chartAxis';
import { withZeroCrossings } from '@/lib/performance/perfSeries';
import { formatSignedFraction } from '@/lib/utils/format';

import styles from './ShareChart.module.scss';

type Point = { time: number; value: number };

type Props = {
  points: readonly Point[];
  label: string;
  /** Height in px; omitted, the chart fills the height its parent gives it (`fill` class sizes the box). */
  height?: number;
  /** Axis label of a value (`ticks` are all the axis values, for the decimals). Ignored when `relative`. */
  format?: (value: number, ticks: readonly number[]) => string;
  /** The value in the hover read-out; defaults to `format`. */
  readout?: (value: number) => string;
  /** Axis and read-out show the change from the first point in percent (an index or a share price). */
  relative?: boolean;
  /** Fill to a zero line, green above and red below (PnL; a change in `relative` mode). */
  zero?: boolean;
  /** Times are unix seconds (dates on the axis); false for an index series without dates. */
  dated?: boolean;
  className?: string;
};

export { dateTicks };

const FALLBACK_W = 760;
const PAD = { l: 4, r: 62, t: 22, b: 22 };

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

/** A value through time: line and soft area, round grid lines labelled on the right, four dates, the last value in a
 *  pill on the axis, and a crosshair with a read-out of the point under the pointer. With `zero` (PnL, or a change
 *  in `relative` mode) the area is filled to a zero line, green above it and red below, the line changing colour where
 *  it crosses; otherwise the colour is the direction over the whole line. */
const ShareChart: React.FC<Props> = ({
  points,
  label,
  height,
  format = (v) => v.toFixed(4),
  readout,
  relative = false,
  zero = false,
  dated = true,
  className,
}) => {
  const id = useId();
  const [hover, setHover] = useState<number | null>(null);
  const [ref, box] = useBox<HTMLDivElement>();
  if (points.length < 2) return null;

  const W = box?.w ?? FALLBACK_W;
  const H = height ?? Math.max(160, box?.h ?? 230);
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
  const at = hover === null ? null : series[hover];
  const lastY = y(last);
  const pill = axisText(last);

  const onMove = (event: React.MouseEvent<SVGRectElement>) => {
    const r = event.currentTarget.getBoundingClientRect();
    const px = ((event.clientX - r.left) / r.width) * (W - PAD.l - PAD.r) + PAD.l;
    let best = 0;
    series.forEach((p, i) => {
      if (Math.abs(x(p.time, i) - px) < Math.abs(x(series[best].time, best) - px)) best = i;
    });
    setHover(best);
  };

  const fill = (tone: 'up' | 'down', clip?: string) => (
    <g
      className={tone === 'up' ? styles.up : styles.down}
      clipPath={clip ? `url(#${clip})` : undefined}
    >
      <path
        d={area}
        fill={`url(#${id}${zero ? tone : 'g'})`}
      />
      <path
        className={styles.line}
        d={line}
      />
    </g>
  );
  const tip = at && hover !== null ? `${readText(at.value)}${dated ? `  ${formatHoverDate(at.time, span)}` : ''}` : '';
  const tipW = tip.length * 7 + 14;
  const tipX = at && hover !== null ? Math.min(Math.max(x(at.time, hover) - tipW / 2, PAD.l), W - PAD.r - tipW) : 0;

  return (
    <div
      ref={ref}
      className={clsx(styles.box, height === undefined && styles.fill, className)}
    >
      <svg
        className={styles.chart}
        width={W}
        height={H}
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label={label}
      >
        <defs>
          {(zero ? (['up', 'down'] as const) : (['g'] as const)).map((key) => (
            <linearGradient
              key={key}
              id={`${id}${key}`}
              // currentColor in a stop resolves on the gradient element, not where the gradient is used: give it the
              // tone's colour here.
              className={key === 'down' || (key === 'g' && !up) ? styles.down : styles.up}
              x1="0"
              x2="0"
              y1={key === 'down' ? '1' : '0'}
              y2={key === 'down' ? '0' : '1'}
            >
              <stop
                offset="0"
                stopColor="currentColor"
                stopOpacity="0.22"
              />
              <stop
                offset="1"
                stopColor="currentColor"
                stopOpacity="0.02"
              />
            </linearGradient>
          ))}
          {zero ? (
            <>
              <clipPath id={`${id}above`}>
                <rect
                  x="0"
                  y="0"
                  width={W}
                  height={Math.max(0, floor)}
                />
              </clipPath>
              <clipPath id={`${id}below`}>
                <rect
                  x="0"
                  y={floor}
                  width={W}
                  height={Math.max(0, H - floor)}
                />
              </clipPath>
            </>
          ) : null}
        </defs>
        {ticks.map((v) =>
          Math.abs(y(v) - lastY) < 13 ? null : (
            <g key={v}>
              <line
                className={clsx(styles.grid, zero && v === 0 && styles.zero)}
                x1={PAD.l}
                x2={W - PAD.r}
                y1={y(v)}
                y2={y(v)}
              />
              <text
                x={W - PAD.r + 8}
                y={y(v) + 3.5}
              >
                {axisText(v)}
              </text>
            </g>
          ),
        )}
        {zero && ticks.includes(0) && Math.abs(y(0) - lastY) < 13 ? (
          <line
            className={clsx(styles.grid, styles.zero)}
            x1={PAD.l}
            x2={W - PAD.r}
            y1={y(0)}
            y2={y(0)}
          />
        ) : null}
        {dated
          ? dates.map((time, k) => (
              <text
                key={k}
                x={x(time, 0)}
                y={H - 5}
                textAnchor={k === 0 ? 'start' : k === dates.length - 1 ? 'end' : 'middle'}
              >
                {formatAxisDate(time, span)}
              </text>
            ))
          : null}
        {zero ? (
          <>
            {fill('up', `${id}above`)}
            {fill('down', `${id}below`)}
          </>
        ) : (
          fill(up ? 'up' : 'down')
        )}
        <g className={clsx(styles.pill, up ? styles.up : styles.down)}>
          <rect
            x={W - PAD.r + 3}
            y={lastY - 9}
            width={PAD.r - 3}
            height={18}
            rx={3}
          />
          <text
            x={W - PAD.r + 3 + (PAD.r - 3) / 2}
            y={lastY + 3.5}
            textAnchor="middle"
          >
            {pill}
          </text>
        </g>
        {at && hover !== null ? (
          <g className={clsx(styles.hover, (zero ? at.value >= 0 : up) ? styles.up : styles.down)}>
            <line
              x1={x(at.time, hover)}
              x2={x(at.time, hover)}
              y1={PAD.t}
              y2={H - PAD.b}
            />
            <circle
              cx={x(at.time, hover)}
              cy={y(at.value)}
              r="3.5"
            />
            <rect
              x={tipX}
              y={0}
              width={tipW}
              height={17}
              rx={3}
            />
            <text
              x={tipX + 7}
              y={12}
            >
              {tip}
            </text>
          </g>
        ) : null}
        <rect
          x={PAD.l}
          y={PAD.t}
          width={Math.max(0, W - PAD.l - PAD.r)}
          height={Math.max(0, H - PAD.t - PAD.b)}
          fill="transparent"
          onMouseMove={onMove}
          onMouseLeave={() => setHover(null)}
        />
      </svg>
    </div>
  );
};

/** The fall from the running peak under the share-price chart, on the same time scale. */
export const DrawdownBand: React.FC<{ points: readonly Point[]; label: string }> = ({ points, label }) => {
  const [ref, box] = useBox<HTMLDivElement>();
  if (points.length < 2) return null;
  const W = box?.w ?? FALLBACK_W;
  const H = 64;
  let peak = -Infinity;
  const dd = points.map((p) => {
    peak = Math.max(peak, p.value);
    return peak > 0 ? p.value / peak - 1 : 0;
  });
  const lo = Math.min(-0.005, ...dd);
  const t0 = points[0].time;
  const t1 = points[points.length - 1].time;
  const x = (time: number, i: number) =>
    PAD.l + (t1 > t0 ? (time - t0) / (t1 - t0) : i / (points.length - 1)) * (W - PAD.l - PAD.r);
  const y = (d: number) => 4 + (d / lo) * (H - 8);
  const line = dd.map((d, i) => `${i ? 'L' : 'M'}${x(points[i].time, i).toFixed(1)} ${y(d).toFixed(1)}`).join('');
  return (
    <div
      ref={ref}
      className={styles.box}
    >
      <svg
        className={clsx(styles.chart, styles.down)}
        width={W}
        height={H}
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label={label}
      >
        <line
          className={styles.grid}
          x1={PAD.l}
          x2={W - PAD.r}
          y1={4}
          y2={4}
        />
        <line
          className={styles.grid}
          x1={PAD.l}
          x2={W - PAD.r}
          y1={H - 4}
          y2={H - 4}
        />
        <path
          className={styles.band}
          d={`${line}L${x(t1, points.length - 1).toFixed(1)} 4L${PAD.l} 4Z`}
        />
        <path
          className={styles.thin}
          d={line}
        />
        <text
          x={W - PAD.r + 8}
          y={12}
        >
          0%
        </text>
        <text
          x={W - PAD.r + 8}
          y={H - 4}
        >
          {`−${(Math.abs(lo) * 100).toFixed(1)}%`}
        </text>
      </svg>
    </div>
  );
};

/** The worst fall from a running peak in a series, positive. */
export function worstDrawdown(points: readonly Point[]): number {
  let peak = -Infinity;
  let worst = 0;
  for (const p of points) {
    peak = Math.max(peak, p.value);
    if (peak > 0) worst = Math.max(worst, 1 - p.value / peak);
  }
  return worst;
}

export default ShareChart;
