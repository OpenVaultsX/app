'use client';

import React from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import MarketSelector from '@/components/MarketSelector/MarketSelector';
import type { MarketAdder } from '@/lib/hooks/useAddMarket';
import type { MarketStats } from '@/lib/hooks/useMarketData';
import type { TerminalMarket } from '@/lib/terminal/markets';
import type { Market } from '@/lib/types/market';
import { NUMBER_LOCALE, formatFundingRate, formatPct } from '@/lib/utils/format';

import styles from './TradeTerminal.module.scss';
import { useFundingCountdown, useMarketBar } from './useMarketBar';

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

/** Time left to the next hourly funding payment, hh:mm:ss. */
const FundingCountdown: React.FC = () => <>{useFundingCountdown()}</>;

/** The market strip: what is being traded and its 24 h figures, the first thing a trader reads. */
const MarketBar: React.FC<Props> = ({ markets, market, mids, stats, priceDecimals, onSelect, adder }) => {
  const t = useTranslations('Terminal');
  const px = (value: number) =>
    value.toLocaleString(NUMBER_LOCALE, { minimumFractionDigits: priceDecimals, maximumFractionDigits: priceDecimals });
  const vm = useMarketBar(market, stats);
  const { change, changePct, up, starred } = vm;

  return (
    <div className={styles.marketBar}>
      {market ? (
        <button
          type="button"
          className={clsx(styles.starToggle, starred && styles.starToggleOn)}
          aria-pressed={starred}
          aria-label={t('favorite')}
          title={t('favorite')}
          onClick={vm.toggleStar}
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
