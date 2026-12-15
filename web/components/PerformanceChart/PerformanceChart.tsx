'use client';

import React, { useEffect, useRef } from 'react';
import { useLocale } from 'next-intl';
import {
  BaselineSeries,
  ColorType,
  createChart,
  CrosshairMode,
  LineStyle,
  type IChartApi,
  type ISeriesApi,
  type UTCTimestamp,
} from 'lightweight-charts';

import type { HistoryPoint } from '@/lib/performance/metrics';
import { useChartColors } from '@/lib/theme';

import styles from './PerformanceChart.module.scss';

export type PerformanceMetric = 'return' | 'earned' | 'mine';

type Props = { points: HistoryPoint[]; metric: PerformanceMetric };

/**
 * Vault performance over a window. The line is green above where the window started and red below it, so the
 * colour answers "would I be up if I had entered at the left edge".
 */
const PerformanceChart: React.FC<Props> = ({ points, metric }) => {
  const container = useRef<HTMLDivElement>(null);
  const chart = useRef<IChartApi | null>(null);
  const series = useRef<ISeriesApi<'Baseline'> | null>(null);
  const locale = useLocale();
  const colors = useChartColors();

  useEffect(() => {
    if (!container.current) return;
    const instance = createChart(container.current, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: 'transparent' },
        textColor: colors.text,
        fontFamily: getComputedStyle(document.body).fontFamily,
        attributionLogo: false,
      },
      grid: { vertLines: { visible: false }, horzLines: { color: colors.grid } },
      crosshair: {
        mode: CrosshairMode.Magnet,
        vertLine: { color: colors.accent, style: LineStyle.Dashed, labelBackgroundColor: colors.surfaceRaised },
        horzLine: { color: colors.accent, style: LineStyle.Dashed, labelBackgroundColor: colors.surfaceRaised },
      },
      timeScale: { borderVisible: false, timeVisible: true, fixLeftEdge: true, fixRightEdge: true },
      rightPriceScale: { borderVisible: false, scaleMargins: { top: 0.15, bottom: 0.08 } },
      localization: { locale },
      handleScroll: false,
      handleScale: false,
    });
    series.current = instance.addSeries(BaselineSeries, {
      lineWidth: 2,
      topLineColor: colors.positive,
      topFillColor1: colors.positiveFill,
      topFillColor2: colors.positiveFade,
      bottomLineColor: colors.negative,
      bottomFillColor1: colors.negativeFade,
      bottomFillColor2: colors.negativeFill,
      priceLineVisible: false,
      lastValueVisible: true,
    });
    chart.current = instance;
    return () => {
      instance.remove();
      chart.current = null;
      series.current = null;
    };
  }, [locale, colors]);

  useEffect(() => {
    if (!series.current || points.length === 0) return;
    const start = points[0];
    const value = (point: HistoryPoint) =>
      metric === 'return'
        ? (point.sharePrice / start.sharePrice - 1) * 100
        : // Your earnings are shown as they stand (since you joined); the vault's as made within the window.
          metric === 'mine'
          ? point.earned
          : point.earned - start.earned;
    // One value per second at most: lightweight-charts needs strictly increasing times.
    const data = points
      .filter((point, i) => i === 0 || point.time > points[i - 1].time)
      .map((point) => ({ time: point.time as UTCTimestamp, value: value(point) }));
    series.current.applyOptions({
      baseValue: { type: 'price', price: 0 },
      priceFormat:
        metric === 'return'
          ? { type: 'custom', formatter: (v: number) => `${v >= 0 ? '+' : ''}${v.toFixed(2)}%`, minMove: 0.01 }
          : { type: 'custom', formatter: (v: number) => `${v < 0 ? '−' : ''}$${Math.abs(v).toFixed(0)}`, minMove: 1 },
    });
    series.current.setData(data);
    chart.current?.timeScale().fitContent();
  }, [points, metric, locale, colors]);

  return (
    <div
      ref={container}
      className={styles.chart}
    />
  );
};

export default PerformanceChart;
