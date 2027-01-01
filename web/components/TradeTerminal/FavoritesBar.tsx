'use client';

import React from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import type { Market } from '@/lib/types/market';

import { formatPct } from '@/lib/utils/format';
import styles from './TradeTerminal.module.scss';
import { useFavoritesBar } from './useFavoritesBar';

type Props = { markets: Market[]; selected: Market | undefined; onSelect: (market: Market) => void };

/** Starred markets across the top with their 24 h change, one click to switch, as on Hyperliquid. */
const FavoritesBar: React.FC<Props> = ({ markets, selected, onSelect }) => {
  const t = useTranslations('Terminal');
  const vm = useFavoritesBar(markets);

  return (
    <nav
      className={styles.favorites}
      aria-label={t('favorites')}
    >
      <span
        className={styles.favoritesStar}
        aria-hidden="true"
      >
        ★
      </span>
      {vm.items.length === 0 ? <span className={styles.muted}>{t('noFavoritesBar')}</span> : null}
      {vm.items.map(({ market, change }) => {
        return (
          <button
            key={market.coin}
            type="button"
            className={clsx(styles.favorite, selected?.coin === market.coin && styles.favoriteActive)}
            onClick={() => onSelect(market)}
          >
            <span>{market.label}</span>
            {change !== null ? (
              <span className={change >= 0 ? styles.up : styles.down}>{formatPct(change)}</span>
            ) : null}
          </button>
        );
      })}
    </nav>
  );
};

export default FavoritesBar;
