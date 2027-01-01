'use client';

import React from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import { changeDecimals } from '@/lib/terminal/chartMath';
import { formatDuration, NUMBER_LOCALE } from '@/lib/utils/format';

import styles from './PriceChart.module.scss';
import { usePriceChart, type PriceChartArgs } from './usePriceChart';

const PriceChart: React.FC<PriceChartArgs> = (props) => {
  const t = useTranslations('Terminal');
  const vm = usePriceChart(props);
  const { priceDecimals } = props;
  const { ruler, reading, box, legend, menu, fmt, sign } = vm;

  return (
    <div
      ref={vm.wrap}
      className={styles.wrap}
    >
      <div
        ref={vm.container}
        className={clsx(styles.chart, vm.measuring && styles.measuring)}
      />
      <div className={styles.tools}>
        <button
          type="button"
          className={clsx(styles.tool, vm.measuring && styles.toolOn)}
          aria-pressed={vm.measuring}
          title={t('measureHint')}
          onClick={vm.toggleMeasure}
        >
          {t('measure')}
        </button>
        <button
          type="button"
          className={styles.tool}
          onClick={vm.resetView}
        >
          {t('resetView')}
        </button>
      </div>
      {legend ? (
        <div
          className={clsx(styles.legend, legend.close >= legend.open ? styles.up : styles.down)}
          aria-hidden="true"
        >
          <span>
            O <b>{fmt(legend.open)}</b>
          </span>
          <span>
            H <b>{fmt(legend.high)}</b>
          </span>
          <span>
            L <b>{fmt(legend.low)}</b>
          </span>
          <span>
            C <b>{fmt(legend.close)}</b>
          </span>
          <span>
            <b>
              {sign(legend.close - legend.open)}
              {fmt(Math.abs(legend.close - legend.open))} ({sign(legend.close - legend.open)}
              {Math.abs(legend.open ? (legend.close / legend.open - 1) * 100 : 0).toFixed(2)}%)
            </b>
          </span>
        </div>
      ) : null}
      {vm.measuring && !ruler ? <p className={styles.hint}>{t('measureStart')}</p> : null}
      {reading && ruler && box ? (
        <div
          className={clsx(styles.ruler, reading.change >= 0 ? styles.up : styles.down)}
          style={box}
          aria-hidden="true"
        >
          <span
            className={styles.rulerLabel}
            style={ruler.to.y >= ruler.from.y ? { top: '100%' } : { bottom: '100%' }}
          >
            <span>
              {sign(reading.change)}
              {Math.abs(reading.change).toLocaleString(NUMBER_LOCALE, {
                maximumFractionDigits: changeDecimals(ruler.from.price),
              })}{' '}
              ({sign(reading.pct)}
              {Math.abs(reading.pct).toFixed(2)}%)
            </span>
            <span>
              {t('bars', { count: Math.abs(reading.bars) })}, {formatDuration(reading.seconds)}
            </span>
          </span>
        </div>
      ) : null}
      {menu ? (
        <div
          className={styles.menu}
          role="menu"
          style={{ left: menu.x, top: menu.y }}
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => vm.copy(menu.price.toFixed(priceDecimals), t('copiedPrice'))}
          >
            {t('copyPrice', { price: fmt(menu.price) })}
          </button>
          {menu.time !== null ? (
            <button
              type="button"
              role="menuitem"
              onClick={() => vm.copy(new Date(menu.time! * 1000).toISOString(), t('copiedTime'))}
            >
              {t('copyTime', { time: vm.clock(menu.time) })}
            </button>
          ) : null}
          <button
            type="button"
            role="menuitem"
            onClick={() => vm.measureFromMenu(menu)}
          >
            {t('measureFromHere')}
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={vm.resetFromMenu}
          >
            {t('resetView')}
          </button>
        </div>
      ) : null}
      {vm.copied ? (
        <p
          className={styles.copied}
          role="status"
        >
          {vm.copied}
        </p>
      ) : null}
    </div>
  );
};

export default PriceChart;
