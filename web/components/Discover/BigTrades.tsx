'use client';

import React, { useMemo } from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import TradesTable, { useTradesClock } from '@/components/Trades/TradesTable';
import { capPerVault, usePlatform, useTrades } from '@/lib/data';
import { BIG_TRADE_MIN_FRACTION, BIG_TRADE_MIN_USD } from '@/lib/math/thresholds';
import { formatCompactUsd, formatFraction } from '@/lib/utils/format';
import { discoverable } from '@/lib/vaults/discover';
import type { VaultStats } from '@/lib/vaults/stats';

import styles from './Discover.module.scss';

/** Rows the block holds (it scrolls inside the frame), at most BIG_TRADES_PER_VAULT of one vault. */
export const BIG_TRADES_ROWS = 30;
export const BIG_TRADES_PER_VAULT = 3;

/**
 * Recent large trades of the listed vaults: the indexer's `trades` feed, live, filtered
 * to the vaults Discover lists (`discoverable`). Rendered only where this deployment has the indexer: there is no
 * direct read that could apply the rule. `vaults` null while the list is still settling: the rows wait for it. One
 * vault shows at most BIG_TRADES_PER_VAULT rows (the request asks the indexer for that; live rows are capped here
 * too). The footer's count is the indexer's, over every vault's large trades, and says so.
 */
const BigTrades: React.FC<{ vaults: VaultStats[] | null }> = ({ vaults }) => {
  const t = useTranslations('Discover');
  const trades = useTrades({ limit: BIG_TRADES_ROWS * 2, perVault: BIG_TRADES_PER_VAULT });
  const platform = usePlatform();
  const now = useTradesClock();
  const listed = useMemo(
    () => (vaults ? new Map(discoverable(vaults).map((v) => [v.address.toLowerCase(), v])) : null),
    [vaults],
  );
  const rows = useMemo(
    () =>
      listed && trades.answered
        ? capPerVault(
            trades.rows.filter((r) => listed.has(r.vault.toLowerCase())),
            BIG_TRADES_PER_VAULT,
          )
        : null,
    [listed, trades.answered, trades.rows],
  );
  if (!trades.served) return null;
  const day = platform.data?.trades?.day ?? null;
  const asOf = trades.asOf;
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
          rows={trades.failed && !rows ? [] : rows}
          limit={BIG_TRADES_ROWS}
          compact
          stats={listed ?? undefined}
          emptyText={trades.failed ? t('trades.unavailable') : t('trades.empty')}
          now={now}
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
