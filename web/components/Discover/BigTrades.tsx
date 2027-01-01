'use client';

import React from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import TradesTable from '@/components/Trades/TradesTable';
import { BIG_TRADE_MIN_FRACTION, BIG_TRADE_MIN_USD } from '@/lib/math/thresholds';
import { formatCompactUsd, formatFraction } from '@/lib/utils/format';
import type { VaultStats } from '@/lib/vaults/stats';

import styles from './Discover.module.scss';
import { BIG_TRADES_ROWS, useBigTrades } from './useBigTrades';

/**
 * Recent large trades of the listed vaults: the indexer's `trades` feed, live, filtered
 * to the vaults Discover lists (`discoverable`). Rendered only where this deployment has the indexer: there is no
 * direct read that could apply the rule. `vaults` null while the list is still settling: the rows wait for it. One
 * vault shows at most BIG_TRADES_PER_VAULT rows (the request asks the indexer for that; live rows are capped here
 * too). The footer's count is the indexer's, over every vault's large trades, and says so.
 */
const BigTrades: React.FC<{ vaults: VaultStats[] | null }> = ({ vaults }) => {
  const t = useTranslations('Discover');
  const vm = useBigTrades(vaults);
  if (!vm.served) return null;
  const { day, asOf } = vm;
  const rule = t('trades.rule', {
    pct: formatFraction(BIG_TRADE_MIN_FRACTION, 0),
    usd: formatCompactUsd(BIG_TRADE_MIN_USD),
  });
  return (
    <section
      className={clsx(styles.toplist, styles.trades)}
      aria-label={t('trades.title')}
    >
      {/* The rule: a tooltip on the title, and read out with it for screen readers. */}
      <header
        className={styles.eyebrow}
        title={rule}
      >
        {t('trades.title')}
        <span className={styles.srOnly}>{rule}</span>
      </header>
      <div className={styles.tradesBody}>
        <TradesTable
          rows={vm.rows}
          limit={BIG_TRADES_ROWS}
          compact
          stats={vm.listed ?? undefined}
          emptyText={vm.failed ? t('trades.unavailable') : t('trades.empty')}
          now={vm.now}
        />
      </div>
      <div className={clsx(styles.tfoot, styles.tradesFoot)}>
        <span>{day === null ? '' : t('trades.day', { count: day })}</span>
        <span>
          {asOf === null ? '' : t('trades.asOf', { time: new Date(asOf * 1000).toISOString().slice(11, 19) })}
        </span>
      </div>
    </section>
  );
};

export default BigTrades;
