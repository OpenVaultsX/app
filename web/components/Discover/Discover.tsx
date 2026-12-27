'use client';

import React, { useState } from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import { CARD_STYLES, DISCOVER_VIEWS, useCardStyle, useDiscoverView } from '@/lib/discoverPrefs';
import { useNarrow } from '@/lib/hooks/useNarrow';
import { useVaultStats } from '@/lib/hooks/useVaultStats';
import {
  AGE_STEPS,
  DEFAULT_FILTER,
  discoverable,
  DRAWDOWN_SLIDER,
  orderVaults,
  passes,
  STAKE_SLIDER,
  type DiscoverFilter,
  type DiscoverOrder,
} from '@/lib/vaults/discover';
import Button from '@/ui/Button/Button';

import styles from './Discover.module.scss';
import DiscoverTop from './DiscoverTop';
import PhoneDeck from './PhoneDeck';
import VaultCard from './VaultCard';
import VaultTable from './VaultTable';

const ORDERS: DiscoverOrder[] = ['month', 'drawdown', 'stake', 'age'];

/**
 * Discover: the vault of the week and the month's best, curated lists, then every vault with filters as cards (three
 * looks) or a table. Every figure comes from useVaultStats; one it cannot get shows as "—".
 */
const Discover: React.FC = () => {
  const t = useTranslations('Discover');
  const { stats, isLoading, isDeployed } = useVaultStats();
  const [filter, setFilter] = useState<DiscoverFilter>(DEFAULT_FILTER);
  const [view, setView] = useDiscoverView();
  const [look, setLook] = useCardStyle();
  const narrow = useNarrow();
  const set = <K extends keyof DiscoverFilter>(key: K, value: DiscoverFilter[K]) =>
    setFilter((f) => ({ ...f, [key]: value }));
  const shown = orderVaults(
    discoverable(stats).filter((v) => passes(v, filter)),
    filter.order,
  );
  const empty = (
    <div className={styles.empty}>
      <h3>{t('empty.title')}</h3>
      <p>{t('empty.body')}</p>
      <Button
        theme="secondary"
        onClick={() => setFilter(DEFAULT_FILTER)}
      >
        {t('filters.reset')}
      </Button>
    </div>
  );

  if (!isDeployed) return <p className={styles.note}>{t('notDeployed')}</p>;

  return (
    <div className={styles.discover}>
      {narrow ? null : (
        <DiscoverTop
          vaults={stats}
          loading={isLoading && stats.length === 0}
        />
      )}
      <div
        className={styles.allh}
        id="all-vaults"
      >
        <h3>{t('all.title')}</h3>
      </div>
      {narrow ? (
        <PhoneDeck
          list={shown}
          empty={empty}
          filters={
            <FilterPanel
              filter={filter}
              set={set}
              count={shown.length}
              reset={() => setFilter(DEFAULT_FILTER)}
            />
          }
        />
      ) : (
        <FilterPanel
          filter={filter}
          set={set}
          count={shown.length}
          reset={() => setFilter(DEFAULT_FILTER)}
        />
      )}
      {narrow ? null : (
        <>
          <div className={styles.dtool}>
            <span
              className={styles.seg}
              role="group"
              aria-label={t('view.label')}
            >
              {DISCOVER_VIEWS.map((v) => (
                <button
                  key={v}
                  type="button"
                  aria-pressed={view === v}
                  className={clsx(view === v && styles.on)}
                  onClick={() => setView(v)}
                >
                  {t(`view.${v}`)}
                </button>
              ))}
            </span>
            <span className={styles.spacer} />
            {view === 'cards' ? (
              <>
                <span className={styles.cslab}>{t('view.style')}</span>
                <span
                  className={styles.seg}
                  role="group"
                  aria-label={t('view.style')}
                >
                  {CARD_STYLES.map((s) => (
                    <button
                      key={s}
                      type="button"
                      aria-pressed={look === s}
                      className={clsx(look === s && styles.on)}
                      onClick={() => setLook(s)}
                    >
                      {t(`view.styles.${s}`)}
                    </button>
                  ))}
                </span>
              </>
            ) : null}
          </div>
          {view === 'table' ? (
            <VaultTable
              vaults={shown}
              empty={empty}
            />
          ) : shown.length ? (
            <div className={clsx(styles.ggrid, look === 'leader' && styles.ggridWide)}>
              {shown.map((v) => (
                <VaultCard
                  key={v.address}
                  vault={v}
                  look={look}
                />
              ))}
            </div>
          ) : (
            empty
          )}
        </>
      )}
      {narrow ? (
        <DiscoverTop
          vaults={stats}
          loading={isLoading && stats.length === 0}
        />
      ) : null}
    </div>
  );
};

type SetFilter = <K extends keyof DiscoverFilter>(key: K, value: DiscoverFilter[K]) => void;

/** The filters: order, worst drawdown, least stake, record, and which kinds of vault show. */
const FilterPanel: React.FC<{ filter: DiscoverFilter; set: SetFilter; count: number; reset: () => void }> = ({
  filter,
  set,
  count,
  reset,
}) => {
  const t = useTranslations('Discover');
  return (
    <div
      className={styles.fpanel}
      role="group"
      aria-label={t('filters.label')}
    >
      <span className={styles.flab}>{t('filters.order')}</span>
      <div
        className={styles.fseg}
        role="group"
        aria-label={t('filters.order')}
      >
        {ORDERS.map((order) => (
          <button
            key={order}
            type="button"
            aria-pressed={filter.order === order}
            className={clsx(filter.order === order && styles.on)}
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
      {(['api', 'hyperliquid', 'stopped'] as const).map((key) => (
        <label
          key={key}
          className={styles.tog}
          title={t.has(`filters.${key}Hint`) ? t(`filters.${key}Hint`) : undefined}
        >
          <input
            type="checkbox"
            className={styles.sw}
            checked={filter[key]}
            onChange={(event) => set(key, event.target.checked)}
          />
          {t(`filters.${key}`)}
        </label>
      ))}
      <span className={styles.fres}>
        {t('filters.count', { count })}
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

export default Discover;
