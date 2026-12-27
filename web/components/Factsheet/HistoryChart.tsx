'use client';

import React, { useState } from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import ShareChart, { DrawdownBand, worstDrawdown } from '@/components/ShareChart/ShareChart';
import { windowed } from '@/lib/performance/metrics';
import { formatFraction, formatSignedFraction } from '@/lib/utils/format';
import { DAY } from '@/lib/vaults/stats';

import styles from './Factsheet.module.scss';

const PERIODS = ['7', '30', '90', 'all'] as const;
type Period = (typeof PERIODS)[number];

type Props = {
  /** The whole series, oldest first (unix seconds). */
  points: readonly { time: number; value: number }[];
  /** The head: what the line is, and optionally its current value. */
  label: string;
  value?: React.ReactNode;
  /** Accessible name of the chart. */
  ariaLabel: string;
  /** Shown instead of the chart while there are fewer than two points. */
  empty: React.ReactNode;
  /** A line under the drawdown band. */
  note?: React.ReactNode;
};

/**
 * A vault's history on its factsheet: the line over the chosen period (7, 30, 90 days or all) with its change, and
 * the falls from the peak under it. A period starts from the value at its left edge (`windowed`), not from the first
 * sample inside it, which in a sparse series can be days later. A period with fewer than two points shows the whole
 * series.
 */
const HistoryChart: React.FC<Props> = ({ points, label, value, ariaLabel, empty, note }) => {
  const t = useTranslations('Factsheet');
  const [period, setPeriod] = useState<Period>('90');
  const shown = period === 'all' ? points : windowed(points, Number(period) * DAY);
  const series = shown.length >= 2 ? shown : points;
  const change = series.length >= 2 ? series[series.length - 1].value / series[0].value - 1 : null;

  return (
    <>
      <div className={styles.chead}>
        <div>
          <span className={styles.lab}>{label}</span>
          {value !== undefined ? <span className={styles.px}>{value}</span> : null}
          {change !== null ? (
            <>
              <span className={clsx(styles.chg, change >= 0 ? styles.up : styles.dn)}>
                {formatSignedFraction(change)}
              </span>
              <span className={styles.per}>
                {period === 'all' ? t('chart.sinceLaunch') : t('chart.over', { days: period })}
              </span>
            </>
          ) : null}
        </div>
        <span
          className={styles.seg}
          role="group"
          aria-label={t('chart.period')}
        >
          {PERIODS.map((p) => (
            <button
              key={p}
              type="button"
              aria-pressed={period === p}
              className={clsx(period === p && styles.on)}
              onClick={() => setPeriod(p)}
            >
              {p === 'all' ? t('chart.all') : t('chart.days', { days: p })}
            </button>
          ))}
        </span>
      </div>
      {series.length >= 2 ? (
        <>
          <ShareChart
            points={series}
            height={270}
            label={ariaLabel}
          />
          <div className={styles.ddlab}>
            <span>{t('chart.drawdown')}</span>
            <b>{t('chart.worst', { pct: formatFraction(worstDrawdown(series)) })}</b>
          </div>
          <DrawdownBand
            points={series}
            label={t('chart.drawdownAria')}
          />
          {note}
        </>
      ) : (
        empty
      )}
    </>
  );
};

export default HistoryChart;
