'use client';

import React from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import { CARD_STYLES, DISCOVER_VIEWS, useCardStyle, useDiscoverFilter, useDiscoverView } from '@/lib/discoverPrefs';
import { useNarrow } from '@/lib/hooks/useNarrow';
import { useSyncReport } from '@/components/SyncStatus/SyncStatus';
import { useVaultStats } from '@/lib/hooks/useVaultStats';
import {
  AGE_STEPS,
  DEFAULT_FILTER,
  DISCOVER_ORDERS,
  discoverable,
  DRAWDOWN_SLIDER,
  kindCounts,
  orderVaults,
  passes,
  PERIODS,
  STAKE_SLIDER,
  VAULT_KINDS,
  type DiscoverFilter,
  type VaultKind,
} from '@/lib/vaults/discover';
import Button from '@/ui/Button/Button';

import EmptyState from '@/ui/EmptyState/EmptyState';
import styles from './Discover.module.scss';
import DiscoverTop from './DiscoverTop';
import PhoneDeck from './PhoneDeck';
import VaultCard from './VaultCard';
import VaultTable from './VaultTable';

/**
 * Discover: the vault of the week and the month's best, curated lists, then every vault with filters as cards (three
 * looks) or a table. The filters (kind, period, order, sliders) are kept per browser (lib/discoverPrefs). Every figure
 * comes from useVaultStats; one it cannot get shows as "—".
 */
const Discover: React.FC = () => {
  const t = useTranslations('Discover');
  const { stats, isDeployed, sync, settled } = useVaultStats();
  useSyncReport(sync);
  // Until the chain has answered once, the top and the counts are placeholders, not an empty list.
  const loading = sync.hyperevm?.answered === false;
  const [filter, setFilter] = useDiscoverFilter();
  const [view, setView] = useDiscoverView();
  const [look, setLook] = useCardStyle();
  const narrow = useNarrow();
  const set = <K extends keyof DiscoverFilter>(key: K, value: DiscoverFilter[K]) =>
    setFilter({ ...filter, [key]: value });
  const listed = discoverable(stats);
  const shown = orderVaults(
    listed.filter((v) => passes(v, filter)),
    filter.order,
    filter.period,
  );
  const counts = kindCounts(listed, filter);
  const empty = loading ? (
    <EmptyState>
      <span className={styles.sk} />
      <span className={clsx(styles.sk, styles.skTall)} />
    </EmptyState>
  ) : (
    <EmptyState title={t('empty.title')}>
      <p>{t('empty.body')}</p>
      <Button
        theme="secondary"
        onClick={() => setFilter(DEFAULT_FILTER)}
      >
        {t('filters.reset')}
      </Button>
    </EmptyState>
  );

  if (!isDeployed) return <p className={styles.note}>{t('notDeployed')}</p>;

  return (
    <div className={styles.discover}>
      {narrow ? null : (
        <DiscoverTop
          vaults={stats}
          settled={settled}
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
              counts={counts}
              loading={loading}
              reset={() => setFilter(DEFAULT_FILTER)}
            />
          }
          period={filter.period}
        />
      ) : (
        <FilterPanel
          filter={filter}
          set={set}
          count={shown.length}
          counts={counts}
          loading={loading}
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
              period={filter.period}
              empty={empty}
            />
          ) : shown.length ? (
            <div className={clsx(styles.ggrid, look === 'leader' && styles.ggridWide)}>
              {shown.map((v) => (
                <VaultCard
                  key={v.address}
                  vault={v}
                  look={look}
                  period={filter.period}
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
          settled={settled}
        />
      ) : null}
    </div>
  );
};

type SetFilter = <K extends keyof DiscoverFilter>(key: K, value: DiscoverFilter[K]) => void;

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

export default Discover;
