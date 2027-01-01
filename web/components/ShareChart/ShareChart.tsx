'use client';

import React from 'react';
import clsx from 'clsx';

import { dateTicks, formatAxisDate } from '@/lib/utils/chartAxis';

import styles from './ShareChart.module.scss';
import { PAD, useShareChart, type Point } from './useShareChart';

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
  const vm = useShareChart({ points, height, format, readout, relative, zero, dated });
  if (!vm.geometry) return null;
  const { W, H, ticks, axisText, x, y, line, area, up, floor, dates, span, lastY, pill } = vm.geometry;
  const { id, hover } = vm;
  const { at, tip, tipW, tipX } = vm.tip;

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

  return (
    <div
      ref={vm.ref}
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
          onMouseMove={vm.move}
          onMouseLeave={vm.leave}
        />
      </svg>
    </div>
  );
};

export default ShareChart;
