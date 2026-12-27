'use client';

import React, { useId, useState } from 'react';
import clsx from 'clsx';

import { DATE_LOCALE } from '@/lib/utils/format';
import { DAY } from '@/lib/vaults/stats';

import styles from './ShareChart.module.scss';

type Point = { time: number; value: number };

type Props = {
  points: readonly Point[];
  label: string;
  height?: number;
  /** Value format on the axis and in the hover read-out. */
  format?: (value: number) => string;
  /** Times are unix seconds (dates on the axis); false for an index series without dates. */
  dated?: boolean;
  className?: string;
};

const W = 760;
const PAD = { l: 4, r: 64, t: 14, b: 22 };

const dateOf = (time: number, long: boolean) =>
  new Date(time * 1000).toLocaleDateString(
    DATE_LOCALE,
    long ? { month: 'short', year: '2-digit' } : { month: 'short', day: 'numeric' },
  );

/**
 * Four axis dates evenly spaced in time. The line's x is time, so picking the dates by point index bunched them where
 * samples are dense (Hyperliquid's: a week apart, then hours apart in the last days) and the labels overlapped.
 */
export function dateTicks(t0: number, t1: number): number[] {
  return t1 > t0 ? [0, 1, 2, 3].map((k) => Math.round(t0 + ((t1 - t0) * k) / 3)) : [t0];
}

/** A share price through time: line and soft area in the direction's colour, three price lines, four dates, and a
 *  read-out of the point under the pointer. */
const ShareChart: React.FC<Props> = ({
  points,
  label,
  height = 230,
  format = (v) => v.toFixed(4),
  dated = true,
  className,
}) => {
  const id = useId();
  const [hover, setHover] = useState<number | null>(null);
  if (points.length < 2) return null;
  const values = points.map((p) => p.value);
  let lo = Math.min(...values);
  let hi = Math.max(...values);
  if (hi - lo < 1e-9) {
    hi += Math.abs(hi) * 0.01 + 1e-6;
    lo -= Math.abs(lo) * 0.01 + 1e-6;
  }
  const pad = (hi - lo) * 0.08;
  const top = hi + pad;
  const bottom = lo - pad;
  const t0 = points[0].time;
  const t1 = points[points.length - 1].time;
  const x = (time: number, i: number) =>
    PAD.l + (dated && t1 > t0 ? (time - t0) / (t1 - t0) : i / (points.length - 1)) * (W - PAD.l - PAD.r);
  const y = (value: number) => PAD.t + ((top - value) * (height - PAD.t - PAD.b)) / (top - bottom);
  const line = points.map((p, i) => `${i ? 'L' : 'M'}${x(p.time, i).toFixed(1)} ${y(p.value).toFixed(1)}`).join('');
  const up = values[values.length - 1] >= values[0];
  const long = t1 - t0 > 180 * DAY;
  const ticks = dateTicks(t0, t1);
  const at = hover === null ? null : points[hover];

  const onMove = (event: React.MouseEvent<SVGRectElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const px = ((event.clientX - box.left) / box.width) * (W - PAD.l - PAD.r) + PAD.l;
    let best = 0;
    points.forEach((p, i) => {
      if (Math.abs(x(p.time, i) - px) < Math.abs(x(points[best].time, best) - px)) best = i;
    });
    setHover(best);
  };

  return (
    <svg
      className={clsx(styles.chart, up ? styles.up : styles.down, className)}
      viewBox={`0 0 ${W} ${height}`}
      role="img"
      aria-label={label}
    >
      <defs>
        <linearGradient
          id={`${id}g`}
          x1="0"
          x2="0"
          y1="0"
          y2="1"
        >
          <stop
            offset="0"
            stopColor="currentColor"
            stopOpacity="0.2"
          />
          <stop
            offset="1"
            stopColor="currentColor"
            stopOpacity="0"
          />
        </linearGradient>
      </defs>
      {[lo, (lo + hi) / 2, hi].map((v) => (
        <g key={v}>
          <line
            className={styles.grid}
            x1={PAD.l}
            x2={W - PAD.r}
            y1={y(v)}
            y2={y(v)}
          />
          <text
            x={W - PAD.r + 8}
            y={y(v) + 3.5}
          >
            {format(v)}
          </text>
        </g>
      ))}
      {dated
        ? ticks.map((time, k) => (
            <text
              key={k}
              x={x(time, 0)}
              y={height - 5}
              textAnchor={k === 0 ? 'start' : k === ticks.length - 1 ? 'end' : 'middle'}
            >
              {dateOf(time, long)}
            </text>
          ))
        : null}
      <path
        d={`${line}L${x(t1, points.length - 1).toFixed(1)} ${height - PAD.b}L${PAD.l} ${height - PAD.b}Z`}
        fill={`url(#${id}g)`}
      />
      <path
        className={styles.line}
        d={line}
      />
      {at && hover !== null ? (
        <g className={styles.hover}>
          <line
            x1={x(at.time, hover)}
            x2={x(at.time, hover)}
            y1={PAD.t}
            y2={height - PAD.b}
          />
          <circle
            cx={x(at.time, hover)}
            cy={y(at.value)}
            r="3.5"
          />
          <text
            x={Math.min(Math.max(x(at.time, hover), 60), W - PAD.r - 60)}
            y={PAD.t - 3}
            textAnchor="middle"
          >
            {format(at.value)}
            {dated ? `  ${dateOf(at.time, false)}` : ''}
          </text>
        </g>
      ) : null}
      <rect
        x={PAD.l}
        y={PAD.t}
        width={W - PAD.l - PAD.r}
        height={height - PAD.t - PAD.b}
        fill="transparent"
        onMouseMove={onMove}
        onMouseLeave={() => setHover(null)}
      />
    </svg>
  );
};

/** The fall from the running peak under the share-price chart, on the same time scale. */
export const DrawdownBand: React.FC<{ points: readonly Point[]; label: string }> = ({ points, label }) => {
  if (points.length < 2) return null;
  const H = 78;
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
    <svg
      className={clsx(styles.chart, styles.down)}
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
