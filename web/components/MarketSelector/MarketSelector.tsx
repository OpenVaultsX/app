'use client';

import React from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import type { MarketAdder } from '@/lib/hooks/useAddMarket';
import type { MarketAddition, TerminalMarket } from '@/lib/terminal/markets';
import type { Market } from '@/lib/types/market';
import { formatCompactUsd, formatFundingRate, formatPct, formatPrice } from '@/lib/utils/format';

import TabBar from '@/ui/TabBar/TabBar';

import styles from './MarketSelector.module.scss';
import { useMarketSelector, type SortKey } from './useMarketSelector';

type Props = {
  /** Active rows the vault trades now; inactive ones it could add (lib/terminal/markets). */
  markets: TerminalMarket[];
  selected: Market | undefined;
  mids: Record<string, string>;
  onSelect: (market: Market) => void;
  /** Set when the viewer may add inactive markets (the leader of a running API vault); others see them muted. */
  adder?: MarketAdder;
};

/**
 * Market picker as a sortable table, the way exchange terminals do it: tabs for perps, spot, HIP-3 and favourites,
 * search, and per market its price, 24h change, funding, volume and open interest. Markets the vault does not count
 * in its NAV yet are listed muted and cannot be picked; the leader adds them from the row (the whole dex, or the
 * pair's token), and they turn active once the transaction confirmed.
 */
const MarketSelector: React.FC<Props> = ({ markets, selected, mids, onSelect, adder }) => {
  const t = useTranslations('Terminal');
  const vm = useMarketSelector(markets, mids, onSelect);
  const { sort, favorites } = vm;

  const header = (key: SortKey, label: string, align: 'left' | 'right' = 'right') => (
    <button
      type="button"
      className={clsx(styles.sort, align === 'right' && styles.right, sort.key === key && styles.sorted)}
      aria-sort={sort.key === key ? (sort.ascending ? 'ascending' : 'descending') : 'none'}
      onClick={() => vm.sortBy(key)}
    >
      {label}
      {sort.key === key ? (sort.ascending ? ' ↑' : ' ↓') : ''}
    </button>
  );

  /** The row's right end for an inactive market: the add button for whoever may, a note for everyone else. */
  const action = (add: MarketAddition) => {
    if (!adder)
      return (
        <span
          className={styles.notInVault}
          title={t('notInVaultHint')}
        >
          {t('notInVault')}
        </span>
      );
    const label =
      add.kind === 'dex' ? t('addDex', { dex: add.name }) : t('trackSpot', { token: add.label.split('/')[0] });
    const title =
      add.kind === 'dex'
        ? t('addDexHint', { label: add.label, count: add.markets })
        : t('trackSpotHint', { token: add.label.split('/')[0], pair: add.label });
    return (
      <button
        type="button"
        className={styles.add}
        disabled={adder.pending}
        title={title}
        onClick={(event) => {
          event.stopPropagation();
          void adder.add(add);
        }}
      >
        {label}
      </button>
    );
  };

  return (
    <div
      ref={vm.root}
      className={styles.selector}
    >
      <button
        type="button"
        className={styles.current}
        aria-expanded={vm.open}
        aria-haspopup="dialog"
        onClick={vm.toggle}
      >
        <strong>{selected?.label ?? t('pickMarket')}</strong>
        <span
          className={clsx(styles.chevron, vm.open && styles.chevronOpen)}
          aria-hidden
        >
          ▾
        </span>
      </button>
      {vm.open ? (
        <div
          className={clsx(styles.panel, vm.hasInactive && styles.withActions)}
          role="dialog"
          aria-label={t('pickMarket')}
        >
          <div className={styles.toolbar}>
            <input
              autoFocus
              className={styles.search}
              placeholder={t('searchMarket')}
              value={vm.query}
              onChange={(event) => vm.setQuery(event.target.value)}
            />
            <TabBar
              size="dense"
              value={vm.tab}
              options={(
                [
                  'all',
                  'perp',
                  ...(vm.hasSpot ? (['spot'] as const) : []),
                  ...(vm.hasHip3 ? (['hip3'] as const) : []),
                  'favorites',
                ] as const
              ).map((value) => ({ value, label: t(`marketTab.${value}`) }))}
              onChange={vm.setTab}
            />
          </div>
          <div className={styles.head}>
            <span />
            {header('symbol', t('col.market'), 'left')}
            {header('price', t('col.lastPrice'))}
            {header('change', t('change24h'))}
            {header('funding', t('col.funding'))}
            {header('volume', t('volume24h'))}
            {header('oi', t('openInterest'))}
            <span />
          </div>
          <ul className={styles.list}>
            {vm.rows.map(({ market, stats: s, change }) => (
              <li key={market.asset}>
                <div
                  className={clsx(
                    styles.row,
                    market.asset === selected?.asset && styles.active,
                    !market.active && styles.inactive,
                  )}
                  role="button"
                  tabIndex={market.active ? 0 : -1}
                  aria-disabled={!market.active}
                  onClick={() => vm.pick(market)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') vm.pick(market);
                  }}
                >
                  {market.active ? (
                    <button
                      type="button"
                      className={clsx(styles.star, favorites.has(market.coin) && styles.starOn)}
                      aria-label={t('favorite')}
                      aria-pressed={favorites.has(market.coin)}
                      onClick={(event) => {
                        event.stopPropagation();
                        vm.toggleFavorite(market.coin);
                      }}
                    >
                      ★
                    </button>
                  ) : (
                    <span />
                  )}
                  <span className={styles.symbol}>
                    {market.label}
                    {market.maxLeverage ? <span className={styles.lev}>{market.maxLeverage}x</span> : null}
                    {market.kind === 'spot' ? <span className={styles.tag}>{t('marketTab.spot')}</span> : null}
                    {market.dex ? <span className={styles.tag}>{market.dex}</span> : null}
                  </span>
                  <span className={styles.num}>{s ? formatPrice(s.markPx) : (mids[market.coin] ?? '—')}</span>
                  <span className={clsx(styles.num, change !== null && (change >= 0 ? styles.up : styles.down))}>
                    {change === null ? '—' : formatPct(change * 100)}
                  </span>
                  <span
                    className={clsx(
                      styles.num,
                      s?.funding !== null && s?.funding !== undefined && (s.funding >= 0 ? styles.up : styles.down),
                    )}
                  >
                    {s?.funding === null || s?.funding === undefined ? '—' : formatFundingRate(s.funding)}
                  </span>
                  <span className={styles.num}>{s ? formatCompactUsd(s.dayVolume) : '—'}</span>
                  <span className={styles.num}>{s?.openInterest ? formatCompactUsd(s.openInterest) : '—'}</span>
                  <span className={styles.action}>{market.add ? action(market.add) : null}</span>
                </div>
              </li>
            ))}
            {vm.rows.length === 0 ? (
              <li className={styles.empty}>{vm.tab === 'favorites' ? t('noFavorites') : t('noMarkets')}</li>
            ) : null}
          </ul>
          {adder?.error ? <p className={styles.error}>{adder.error}</p> : null}
        </div>
      ) : null}
    </div>
  );
};

export default MarketSelector;
