'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import { useFavorites } from '@/lib/hooks/useFavorites';
import type { MarketAdder } from '@/lib/hooks/useAddMarket';
import { useAllMarketStats, type MarketRowStats } from '@/lib/hooks/useMarketData';
import { marketMatches, type MarketAddition, type TerminalMarket } from '@/lib/terminal/markets';
import type { Market } from '@/lib/types/market';
import { formatCompactUsd, formatPrice } from '@/lib/utils/format';

import styles from './MarketSelector.module.scss';

type Props = {
  /** Active rows the vault trades now; inactive ones it could add (lib/terminal/markets). */
  markets: TerminalMarket[];
  selected: Market | undefined;
  mids: Record<string, string>;
  onSelect: (market: Market) => void;
  /** Set when the viewer may add inactive markets (the leader of a running API vault); others see them muted. */
  adder?: MarketAdder;
};

type Tab = 'all' | 'perp' | 'spot' | 'hip3' | 'favorites';
type SortKey = 'symbol' | 'price' | 'change' | 'funding' | 'volume' | 'oi';

/** Which tab a market belongs to: main-dex perps, spot pairs or HIP-3 perps. */
const tabOf = (market: Market): Exclude<Tab, 'all' | 'favorites'> =>
  market.kind === 'spot' ? 'spot' : market.dex ? 'hip3' : 'perp';

/**
 * Market picker as a sortable table, the way exchange terminals do it: tabs for perps, spot, HIP-3 and favourites,
 * search, and per market its price, 24h change, funding, volume and open interest. Markets the vault does not count
 * in its NAV yet are listed muted and cannot be picked; the leader adds them from the row (the whole dex, or the
 * pair's token), and they turn active once the transaction confirmed.
 */
const MarketSelector: React.FC<Props> = ({ markets, selected, mids, onSelect, adder }) => {
  const t = useTranslations('Terminal');
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [tab, setTab] = useState<Tab>('all');
  const [sort, setSort] = useState<{ key: SortKey; ascending: boolean }>({ key: 'volume', ascending: false });
  const { favorites: favoriteList, toggle: toggleFavorite } = useFavorites();
  const favorites = useMemo(() => new Set(favoriteList), [favoriteList]);
  // The spot and HIP-3 tabs show only when this vault has (or could add) such markets.
  const hasSpot = markets.some((market) => market.kind === 'spot');
  const hasHip3 = markets.some((market) => market.dex);
  // Inactive rows bring the last column (add button or note) with them.
  const hasInactive = markets.some((market) => !market.active);
  const stats = useAllMarketStats(open, hasHip3);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent | KeyboardEvent) => {
      if (event instanceof KeyboardEvent ? event.key === 'Escape' : !root.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', close);
    };
  }, [open]);

  const rows = useMemo(() => {
    const change = (s?: MarketRowStats) => (s && s.prevDayPx > 0 ? s.markPx / s.prevDayPx - 1 : null);
    const value = (market: Market): number | string | null => {
      const s = stats.get(market.coin);
      switch (sort.key) {
        case 'symbol':
          return market.label;
        case 'price':
          return s?.markPx ?? Number(mids[market.coin] ?? 0);
        case 'change':
          return change(s);
        case 'funding':
          return s?.funding ?? null;
        case 'volume':
          return s?.dayVolume ?? null;
        case 'oi':
          return s?.openInterest ?? null;
      }
    };
    return markets
      .filter((market) => {
        if (tab === 'favorites') {
          if (!favorites.has(market.coin)) return false;
        } else if (tab !== 'all' && tabOf(market) !== tab) return false;
        return marketMatches(market, query);
      })
      .map((market) => ({ market, stats: stats.get(market.coin), change: change(stats.get(market.coin)) }))
      .sort((a, b) => {
        // What the vault trades now first, then what it could add; each part by the chosen column.
        if (a.market.active !== b.market.active) return a.market.active ? -1 : 1;
        const x = value(a.market);
        const y = value(b.market);
        if (x === null) return 1;
        if (y === null) return -1;
        const order = typeof x === 'string' ? x.localeCompare(String(y)) : x - (y as number);
        return sort.ascending ? order : -order;
      })
      .slice(0, 200);
  }, [markets, query, tab, favorites, stats, sort, mids]);

  const header = (key: SortKey, label: string, align: 'left' | 'right' = 'right') => (
    <button
      type="button"
      className={clsx(styles.sort, align === 'right' && styles.right, sort.key === key && styles.sorted)}
      aria-sort={sort.key === key ? (sort.ascending ? 'ascending' : 'descending') : 'none'}
      onClick={() =>
        setSort((current) => ({ key, ascending: current.key === key ? !current.ascending : key === 'symbol' }))
      }
    >
      {label}
      {sort.key === key ? (sort.ascending ? ' ↑' : ' ↓') : ''}
    </button>
  );

  const pick = (market: TerminalMarket) => {
    if (!market.active) return;
    onSelect(market);
    setOpen(false);
    setQuery('');
  };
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
      ref={root}
      className={styles.selector}
    >
      <button
        type="button"
        className={styles.current}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((value) => !value)}
      >
        <strong>{selected?.label ?? t('pickMarket')}</strong>
        <span
          className={clsx(styles.chevron, open && styles.chevronOpen)}
          aria-hidden
        >
          ▾
        </span>
      </button>
      {open ? (
        <div
          className={clsx(styles.panel, hasInactive && styles.withActions)}
          role="dialog"
          aria-label={t('pickMarket')}
        >
          <div className={styles.toolbar}>
            <input
              autoFocus
              className={styles.search}
              placeholder={t('searchMarket')}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            <div
              className={styles.tabs}
              role="tablist"
            >
              {(
                [
                  'all',
                  'perp',
                  ...(hasSpot ? (['spot'] as const) : []),
                  ...(hasHip3 ? (['hip3'] as const) : []),
                  'favorites',
                ] as const
              ).map((value) => (
                <button
                  key={value}
                  type="button"
                  role="tab"
                  aria-selected={tab === value}
                  className={clsx(styles.tab, tab === value && styles.tabActive)}
                  onClick={() => setTab(value)}
                >
                  {t(`marketTab.${value}`)}
                </button>
              ))}
            </div>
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
            {rows.map(({ market, stats: s, change }) => (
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
                  onClick={() => pick(market)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') pick(market);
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
                        toggleFavorite(market.coin);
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
                    {change === null ? '—' : `${change >= 0 ? '+' : ''}${(change * 100).toFixed(2)}%`}
                  </span>
                  <span
                    className={clsx(
                      styles.num,
                      s?.funding !== null && s?.funding !== undefined && (s.funding >= 0 ? styles.up : styles.down),
                    )}
                  >
                    {s?.funding === null || s?.funding === undefined ? '—' : `${(s.funding * 100).toFixed(4)}%`}
                  </span>
                  <span className={styles.num}>{s ? formatCompactUsd(s.dayVolume) : '—'}</span>
                  <span className={styles.num}>{s?.openInterest ? formatCompactUsd(s.openInterest) : '—'}</span>
                  <span className={styles.action}>{market.add ? action(market.add) : null}</span>
                </div>
              </li>
            ))}
            {rows.length === 0 ? (
              <li className={styles.empty}>{tab === 'favorites' ? t('noFavorites') : t('noMarkets')}</li>
            ) : null}
          </ul>
          {adder?.error ? <p className={styles.error}>{adder.error}</p> : null}
        </div>
      ) : null}
    </div>
  );
};

export default MarketSelector;
