'use client';

import React from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import {
  AGE_STEPS,
  DISCOVER_ORDERS,
  DRAWDOWN_SLIDER,
  PERIODS,
  STAKE_SLIDER,
  VAULT_KINDS,
  type DiscoverFilter,
  type VaultKind,
} from '@/lib/vaults/discover';
import Button from '@/ui/Button/Button';

import styles from './Discover.module.scss';

export type SetFilter = <K extends keyof DiscoverFilter>(key: K, value: DiscoverFilter[K]) => void;

/** The filters: which kind of vault, the period and the order, worst drawdown, least stake, record, stopped vaults.
 *  `loading`: the chain has not answered yet, so the counts are "—" rather than zero. */
const FilterPanel: React.FC<{
  filter: DiscoverFilter;
  set: SetFilter;
  count: number;
  counts: Record<VaultKind, number>;
  loading: boolean;
  reset: () => void;
}> = ({ filter, set, count, counts, loading, reset }) => {
  const t = useTranslations('Discover');
  return (
    <div
      className={styles.fpanel}
      role="group"
      aria-label={t('filters.label')}
    >
      <span className={styles.flab}>{t('filters.kind')}</span>
      <div
        className={styles.fseg}
        role="group"
        aria-label={t('filters.kind')}
      >
        {VAULT_KINDS.map((kind) => (
          <button
            key={kind}
            type="button"
            aria-pressed={filter.kind === kind}
            className={clsx(filter.kind === kind && styles.on)}
            title={t.has(`filters.kindHints.${kind}`) ? t(`filters.kindHints.${kind}`) : undefined}
            onClick={() => set('kind', kind)}
          >
            {t(`filters.kinds.${kind}`)}
            <small className={styles.fcount}>{loading ? '—' : counts[kind]}</small>
          </button>
        ))}
      </div>
      <span className={styles.flab}>{t('filters.period')}</span>
      <div
        className={styles.fseg}
        role="group"
        aria-label={t('filters.periodLabel')}
      >
        {PERIODS.map((period) => (
          <button
            key={period}
            type="button"
            aria-pressed={filter.period === period}
            className={clsx(filter.period === period && styles.on)}
            title={t(`filters.periodHints.${period}`)}
            onClick={() => set('period', period)}
          >
            {t(`filters.periods.${period}`)}
          </button>
        ))}
      </div>
      <span className={styles.flab}>{t('filters.order')}</span>
      <div
        className={styles.fseg}
        role="group"
        aria-label={t('filters.order')}
      >
        {DISCOVER_ORDERS.map((order) => (
          <button
            key={order}
            type="button"
            aria-pressed={filter.order === order}
            className={clsx(filter.order === order && styles.on)}
            title={t(`filters.orderHints.${order}`, { period: t(`filters.periodNames.${filter.period}`) })}
            onClick={() => set('order', order)}
          >
            {t(`filters.orders.${order}`)}
          </button>
        ))}
      </div>
      <label className={styles.fg}>
        <span>{t('filters.maxDrawdown')}</span>
        <output>
          {filter.maxDrawdownPct >= DRAWDOWN_SLIDER.max ? t('filters.any') : `−${filter.maxDrawdownPct}%`}
        </output>
        <input
          type="range"
          min={DRAWDOWN_SLIDER.min}
          max={DRAWDOWN_SLIDER.max}
          step={1}
          value={filter.maxDrawdownPct}
          aria-label={t('filters.maxDrawdown')}
          onChange={(event) => set('maxDrawdownPct', Number(event.target.value))}
        />
      </label>
      <label className={styles.fg}>
        <span>{t('filters.minStake')}</span>
        <output>{filter.minStakePct}%</output>
        <input
          type="range"
          min={STAKE_SLIDER.min}
          max={STAKE_SLIDER.max}
          step={1}
          value={filter.minStakePct}
          aria-label={t('filters.minStake')}
          onChange={(event) => set('minStakePct', Number(event.target.value))}
        />
      </label>
      <span className={styles.flab}>{t('filters.record')}</span>
      <div
        className={styles.fseg}
        role="group"
        aria-label={t('filters.record')}
      >
        {AGE_STEPS.map((days) => (
          <button
            key={days}
            type="button"
            aria-pressed={filter.minAgeDays === days}
            className={clsx(filter.minAgeDays === days && styles.on)}
            onClick={() => set('minAgeDays', days)}
          >
            {days ? t('filters.days', { days }) : t('filters.any')}
          </button>
        ))}
      </div>
      <label
        className={styles.tog}
        title={t('filters.stoppedHint')}
      >
        <input
          type="checkbox"
          className={styles.sw}
          checked={filter.stopped}
          onChange={(event) => set('stopped', event.target.checked)}
        />
        {t('filters.stopped')}
      </label>
      <span className={styles.fres}>
        {loading ? '—' : t('filters.count', { count })}
        <Button
          theme="secondary"
          size="small"
          onClick={reset}
        >
          {t('filters.reset')}
        </Button>
      </span>
    </div>
  );
};

export default FilterPanel;
