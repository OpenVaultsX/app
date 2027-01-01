'use client';

import React, { useEffect, useState } from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import MarketSelector from '@/components/MarketSelector/MarketSelector';
import type { MarketAdder } from '@/lib/hooks/useAddMarket';
import { useFavorites } from '@/lib/hooks/useFavorites';
import type { MarketStats } from '@/lib/hooks/useMarketData';
import type { TerminalMarket } from '@/lib/terminal/markets';
import type { Market } from '@/lib/types/market';
import { NUMBER_LOCALE, formatFundingRate, formatPct } from '@/lib/utils/format';

import styles from './TradeTerminal.module.scss';

type Props = {
  markets: TerminalMarket[];
  market: Market | undefined;
  mids: Record<string, string>;
  stats: MarketStats | null;
  priceDecimals: number;
  onSelect: (market: Market) => void;
  /** Set when the viewer may add the picker's inactive markets to the vault. */
  adder?: MarketAdder;
};

/** Whole dollars and cents with separators, as Hyperliquid prints 24 h volume and open interest. */
const fullUsd = (value: number) =>
  value.toLocaleString(NUMBER_LOCALE, {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

/** Time left to the next hourly funding payment, hh:mm:ss, ticking each second. */
const FundingCountdown: React.FC = () => {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(id);
  }, []);
  const left = Math.floor((3_600_000 - (now % 3_600_000)) / 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return <>{`${pad(Math.floor(left / 3600))}:${pad(Math.floor((left % 3600) / 60))}:${pad(left % 60)}`}</>;
};

/** The market strip: what is being traded and its 24 h figures, the first thing a trader reads. */
const MarketBar: React.FC<Props> = ({ markets, market, mids, stats, priceDecimals, onSelect, adder }) => {
  const t = useTranslations('Terminal');
  const px = (value: number) =>
    value.toLocaleString(NUMBER_LOCALE, { minimumFractionDigits: priceDecimals, maximumFractionDigits: priceDecimals });
  const { isFavorite, toggle } = useFavorites();
  const starred = market ? isFavorite(market.coin) : false;
  // The 24 h change of the mark price.
  const change = stats && stats.prevDayPx > 0 ? stats.markPx - stats.prevDayPx : null;
  const changePct = change !== null && stats ? (change / stats.prevDayPx) * 100 : null;
  const up = (change ?? 0) >= 0;

  return (
    <div className={styles.marketBar}>
      {market ? (
        <button
          type="button"
          className={clsx(styles.starToggle, starred && styles.starToggleOn)}
          aria-pressed={starred}
          aria-label={t('favorite')}
          title={t('favorite')}
          onClick={() => toggle(market.coin)}
        >
          {starred ? '★' : '☆'}
        </button>
      ) : null}
      <MarketSelector
        markets={markets}
        selected={market}
        mids={mids}
        onSelect={onSelect}
        adder={adder}
      />
      {market?.maxLeverage ? <span className={styles.leverageTag}>{market.maxLeverage}x</span> : null}
      <dl className={styles.stats}>
        <div>
          <dt>{t('mark')}</dt>
          <dd className={styles.big}>{stats ? px(stats.markPx) : '—'}</dd>
        </div>
        {stats?.oraclePx ? (
          <div>
            <dt>{t('oracle')}</dt>
            <dd>{px(stats.oraclePx)}</dd>
          </div>
        ) : null}
        <div>
          <dt>{t('change24h')}</dt>
          <dd className={up ? styles.up : styles.down}>
            {change !== null && changePct !== null ? `${up ? '+' : ''}${px(change)} / ${formatPct(changePct)}` : '—'}
          </dd>
        </div>
        <div>
          <dt>{t('volume24h')}</dt>
          <dd>{stats ? fullUsd(stats.dayVolume) : '—'}</dd>
        </div>
        {stats?.openInterest ? (
          <div>
            <dt>{t('openInterest')}</dt>
            <dd>{fullUsd(stats.openInterest)}</dd>
          </div>
        ) : null}
        {stats?.funding !== null && stats?.funding !== undefined ? (
          <div>
            <dt>{t('funding')}</dt>
            <dd>
              <span className={stats.funding >= 0 ? styles.up : styles.down}>{formatFundingRate(stats.funding)}</span>{' '}
              <span className={styles.countdown}>
                <FundingCountdown />
              </span>
            </dd>
          </div>
        ) : null}
      </dl>
    </div>
  );
};

export default MarketBar;
