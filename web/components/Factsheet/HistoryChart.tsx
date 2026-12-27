'use client';

import React, { useState } from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import ShareChart from '@/components/ShareChart/ShareChart';
import { CHART_PERIODS, changeOf, ratioOf, type ChartPeriod, type PerfSeries } from '@/lib/performance/perfSeries';
import { formatAxisUsd } from '@/lib/utils/chartAxis';
import { formatSignedFraction, formatSignedUsd, formatUsdValue } from '@/lib/utils/format';

import styles from './Factsheet.module.scss';

/** USDC per share, as the key figures write it. */
const priceText = (v: number) => `$${v.toFixed(4)}`;

const MODES = ['pnl', 'value', 'return', 'price'] as const;
export type Mode = (typeof MODES)[number];

type Props = {
  /** The lines for each period (VaultDetail.series.byPeriod); a `price` line adds the "Share price" series. */
  data: Record<ChartPeriod, PerfSeries>;
  /** What the value line is called: "Account value" (Hyperliquid) or "TVL" (ours). */
  valueLabel: string;
  /** Accessible name of the chart. */
  ariaLabel: string;
  /** Shown instead of the chart when the vault has no history at all. */
  empty: React.ReactNode;
  /** Captions in place of the default ones (e.g. which Hyperliquid windows the lines come from). */
  captions?: Partial<Record<Mode, string>>;
  /** One short line under the chart for this period and series, only when something needs saying. */
  note?: (period: ChartPeriod, mode: Mode) => React.ReactNode;
};

/**
 * A vault's history on its page, the same for our vaults and Hyperliquid's: PnL in USD (default), the vault's size in
 * USD, the time-weighted return in percent, and for our vaults the share price, over 24 hours, 7 or 30 days or since
 * launch. The head gives the
 * period's PnL and return; the strip under the chart gives the PnL of every period at once.
 */
const HistoryChart: React.FC<Props> = ({ data, valueLabel, ariaLabel, empty, captions, note }) => {
  const t = useTranslations('PerfChart');
  const [mode, setMode] = useState<Mode>('pnl');
  const [period, setPeriod] = useState<ChartPeriod>('month');
  const all = data;
  const shown = all[period];
  const hasPrice = Boolean(all.allTime.price);
  const modes = MODES.filter((m) => m !== 'price' || hasPrice);
  if (all.allTime.pnl.length < 2 && all.allTime.index.length < 2 && (all.allTime.price?.length ?? 0) < 2)
    return <>{empty}</>;

  const pnl = changeOf(shown.pnl);
  const ret = mode === 'price' ? ratioOf(shown.price ?? []) : ratioOf(shown.index);
  const line =
    mode === 'pnl' ? shown.pnl : mode === 'value' ? shown.value : mode === 'price' ? (shown.price ?? []) : shown.index;
  const tone = (v: number | null) => (v === null ? undefined : v >= 0 ? styles.up : styles.dn);

  return (
    <div className={styles.perf}>
      <div className={styles.chead}>
        <div className={styles.ctitle}>
          <span className={styles.lab}>
            <b>{mode === 'value' ? valueLabel : t(`title.${mode}`)}</b>
            <span>{captions?.[mode] ?? (mode === 'value' ? t('caption.value') : t(`caption.${mode}`))}</span>
          </span>
          <span className={styles.figs}>
            <span className={tone(pnl)}>{pnl === null ? '—' : formatSignedUsd(pnl, true)}</span>
            <span className={styles.sep}>·</span>
            <span className={tone(ret)}>{formatSignedFraction(ret, 1)}</span>
            <span className={styles.per}>{t(`over.${period}`)}</span>
          </span>
        </div>
        <div className={styles.ctools}>
          <span
            className={styles.seg}
            role="group"
            aria-label={t('seriesLabel')}
          >
            {modes.map((m) => (
              <button
                key={m}
                type="button"
                aria-pressed={mode === m}
                className={clsx(mode === m && styles.on)}
                onClick={() => setMode(m)}
              >
                {m === 'value' ? t('mode.value', { label: valueLabel }) : t(`mode.${m}`)}
              </button>
            ))}
          </span>
          <span
            className={styles.seg}
            role="group"
            aria-label={t('periodLabel')}
          >
            {CHART_PERIODS.map((p) => (
              <button
                key={p}
                type="button"
                aria-pressed={period === p}
                className={clsx(period === p && styles.on)}
                onClick={() => setPeriod(p)}
              >
                {t(`period.${p}`)}
              </button>
            ))}
          </span>
        </div>
      </div>
      <div className={styles.plot}>
        {line.length >= 2 ? (
          <ShareChart
            key={mode}
            points={line}
            label={ariaLabel}
            relative={mode === 'return'}
            zero={mode === 'pnl' || mode === 'return'}
            format={mode === 'price' ? priceText : (v) => formatAxisUsd(v, mode === 'pnl')}
            readout={mode === 'pnl' ? (v) => formatSignedUsd(v) : mode === 'price' ? priceText : formatUsdValue}
          />
        ) : (
          <p className={styles.plotNone}>{t('noData')}</p>
        )}
      </div>
      <dl
        className={styles.pnlStrip}
        aria-label={t('stripLabel')}
      >
        {CHART_PERIODS.map((p) => {
          const v = changeOf(all[p].pnl);
          return (
            <div key={p}>
              <dt>{t(`strip.${p}`)}</dt>
              <dd className={tone(v)}>{v === null ? '—' : formatSignedUsd(v, true)}</dd>
            </div>
          );
        })}
      </dl>
      {note?.(period, mode) ? <p className={styles.cnote}>{note(period, mode)}</p> : null}
    </div>
  );
};

export default HistoryChart;
