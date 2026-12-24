'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import { useFavorites } from '@/lib/hooks/useFavorites';
import { useAllMarketStats, type MarketRowStats } from '@/lib/hooks/useMarketData';
import type { Market } from '@/lib/types/market';
import { formatCompactUsd, formatPrice } from '@/lib/utils/format';
import type { MarketKind } from '@/lib/hyperliquid/precision';

import styles from './MarketSelector.module.scss';

type Props = {
  markets: Market[];
  selected: Market | undefined;
  mids: Record<string, string>;
  onSelect: (market: Market) => void;
};

type Tab = 'all' | MarketKind | 'favorites';
type SortKey = 'symbol' | 'price' | 'change' | 'funding' | 'volume' | 'oi';

/**
 * Market picker as a sortable table, the way exchange terminals do it: tabs for perps, spot and favourites,
 * search, and per market its price, 24h change, funding, volume and open interest.
 */
const MarketSelector: React.FC<Props> = ({ markets, selected, mids, onSelect }) => {
  const t = useTranslations('Terminal');
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [tab, setTab] = useState<Tab>('all');
  const [sort, setSort] = useState<{ key: SortKey; ascending: boolean }>({ key: 'volume', ascending: false });
  const { favorites: favoriteList, toggle: toggleFavorite } = useFavorites();
  const favorites = useMemo(() => new Set(favoriteList), [favoriteList]);
  const stats = useAllMarketStats(open);
  // The local devnet simulates perps only; spot shows up on Hyperliquid itself.
  const hasSpot = markets.some((market) => market.kind === 'spot');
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
    const q = query.trim().toUpperCase();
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
        if (tab === 'perp' && market.kind !== 'perp') return false;
        if (tab === 'spot' && market.kind !== 'spot') return false;
        if (tab === 'favorites' && !favorites.has(market.coin)) return false;
        return !q || market.label.toUpperCase().includes(q);
      })
      .map((market) => ({ market, stats: stats.get(market.coin), change: change(stats.get(market.coin)) }))
      .sort((a, b) => {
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
          className={styles.panel}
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
              {(['all', 'perp', ...(hasSpot ? (['spot'] as const) : []), 'favorites'] as const).map((value) => (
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
          {!hasSpot ? <p className={styles.hint}>{t('noSpotLocal')}</p> : null}
          <div className={styles.head}>
            <span />
            {header('symbol', t('col.market'), 'left')}
            {header('price', t('col.lastPrice'))}
            {header('change', t('change24h'))}
            {header('funding', t('funding'))}
            {header('volume', t('volume24h'))}
            {header('oi', t('openInterest'))}
          </div>
          <ul className={styles.list}>
            {rows.map(({ market, stats: s, change }) => (
              <li key={market.asset}>
                <div
                  className={clsx(styles.row, market.asset === selected?.asset && styles.active)}
                  role="button"
                  tabIndex={0}
                  onClick={() => {
                    onSelect(market);
                    setOpen(false);
                    setQuery('');
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      onSelect(market);
                      setOpen(false);
                    }
                  }}
                >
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
                  <span className={styles.symbol}>
                    {market.label}
                    {market.maxLeverage ? <span className={styles.lev}>{market.maxLeverage}x</span> : null}
                    {market.kind === 'spot' ? <span className={styles.spotTag}>{t('marketTab.spot')}</span> : null}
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
                </div>
              </li>
            ))}
            {rows.length === 0 ? (
              <li className={styles.empty}>{tab === 'favorites' ? t('noFavorites') : t('noMarkets')}</li>
            ) : null}
          </ul>
        </div>
      ) : null}
    </div>
  );
};

export default MarketSelector;
