'use client';

import React from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import { CARD_STYLES, DISCOVER_VIEWS } from '@/lib/discoverPrefs';
import Button from '@/ui/Button/Button';
import EmptyState from '@/ui/EmptyState/EmptyState';
import styles from './Discover.module.scss';
import DiscoverTop from './DiscoverTop';
import FilterPanel from './FilterPanel';
import PhoneDeck from './PhoneDeck';
import VaultCard from './VaultCard';
import VaultTable from './VaultTable';
import { useDiscover } from './useDiscover';

/**
 * Discover: the vault of the week and the month's best, curated lists, then every vault with filters as cards (three
 * looks) or a table. The filters (kind, period, order, sliders) are kept per browser (lib/discoverPrefs). Every figure
 * comes from useVaultStats; one it cannot get shows as "—".
 */
const Discover: React.FC = () => {
  const t = useTranslations('Discover');
  const vm = useDiscover();
  const { filter, loading, shown } = vm;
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
        onClick={vm.reset}
      >
        {t('filters.reset')}
      </Button>
    </EmptyState>
  );

  if (!vm.isDeployed) return <p className={styles.note}>{t('notDeployed')}</p>;

  return (
    <div className={styles.discover}>
      {vm.narrow ? null : (
        <DiscoverTop
          vaults={vm.stats}
          settled={vm.settled}
        />
      )}
      <div
        className={styles.allh}
        id="all-vaults"
      >
        <h3>{t('all.title')}</h3>
      </div>
      {vm.narrow ? (
        <PhoneDeck
          list={shown}
          empty={empty}
          filters={
            <FilterPanel
              filter={filter}
              set={vm.set}
              count={shown.length}
              counts={vm.counts}
              loading={loading}
              reset={vm.reset}
            />
          }
          period={filter.period}
        />
      ) : (
        <FilterPanel
          filter={filter}
          set={vm.set}
          count={shown.length}
          counts={vm.counts}
          loading={loading}
          reset={vm.reset}
        />
      )}
      {vm.narrow ? null : (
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
                  aria-pressed={vm.view === v}
                  className={clsx(vm.view === v && styles.on)}
                  onClick={() => vm.setView(v)}
                >
                  {t(`view.${v}`)}
                </button>
              ))}
            </span>
            <span className={styles.spacer} />
            {vm.view === 'cards' ? (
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
                      aria-pressed={vm.look === s}
                      className={clsx(vm.look === s && styles.on)}
                      onClick={() => vm.setLook(s)}
                    >
                      {t(`view.styles.${s}`)}
                    </button>
                  ))}
                </span>
              </>
            ) : null}
          </div>
          {vm.view === 'table' ? (
            <VaultTable
              vaults={shown}
              period={filter.period}
              empty={empty}
            />
          ) : shown.length ? (
            <div className={clsx(styles.ggrid, vm.look === 'leader' && styles.ggridWide)}>
              {shown.map((v) => (
                <VaultCard
                  key={v.address}
                  vault={v}
                  look={vm.look}
                  period={filter.period}
                />
              ))}
            </div>
          ) : (
            empty
          )}
        </>
      )}
      {vm.narrow ? (
        <DiscoverTop
          vaults={vm.stats}
          settled={vm.settled}
        />
      ) : null}
    </div>
  );
};

export default Discover;
