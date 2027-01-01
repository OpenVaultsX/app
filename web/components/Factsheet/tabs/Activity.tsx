'use client';

import React from 'react';

import { useTranslations } from 'next-intl';

import TradesTable, { useTradesClock } from '@/components/Trades/TradesTable';

import WithdrawalsPanel from '@/components/WithdrawalsPanel/WithdrawalsPanel';

import { fillsToTradeRows, useActivity, useFills, useTrades } from '@/lib/data';

import { formatDay, formatUsd, shortAddress } from '@/lib/utils/format';
import { kindOfMode } from '@/lib/vaults/kinds';
import { stopReasonKey } from '@/lib/vaults/stopReason';

import Button from '@/ui/Button/Button';
import EmptyState from '@/ui/EmptyState/EmptyState';

import styles from '../Factsheet.module.scss';

import type { Props } from './props';

const Activity: React.FC<Props> = ({ vault, details, user }) => {
  const t = useTranslations('Factsheet');
  const tr = useTranslations('StopReason');
  // The account's fills and the vault's own events through the data-source protocol (lib/data): every fill the
  // indexer's node saw and the full event history where it answers, page by page; else the API's latest fills and the
  // event log the page read.
  const feed = useActivity(vault, 10);
  // Trades (fills grouped per burst, every one of this vault's) where the indexer answers; its raw fills otherwise,
  // read only then.
  const trades = useTrades({ vault, all: true, limit: 10 });
  const now = useTradesClock();
  const viaIndexer = trades.served && !trades.failed;
  const fills = useFills(viaIndexer ? undefined : vault, 10);
  const recent = fills.rows;
  const flows = feed.rows.filter((a) => a.kind !== 'paid');
  // A stop says why where its source gave the reason ("Retired by the leader"), else "stopped the vault".
  const flowLabel = (a: (typeof flows)[number]) => {
    const reason = a.kind === 'emergency' ? stopReasonKey(a.reason) : null;
    return reason ? tr(reason) : t(`act.kind.${a.kind}`);
  };
  return (
    <>
      {viaIndexer ? (
        <div
          className={styles.tw}
          title={t('act.tradesHint')}
        >
          <TradesTable
            rows={trades.answered ? trades.rows : null}
            limit={5}
            showVault={false}
            emptyText={t('act.noTradesIdx')}
            now={now}
          />
          {trades.hasMore ? (
            <p className={styles.note}>
              <Button
                size="small"
                theme="secondary"
                loading={trades.loading}
                onClick={trades.more}
              >
                {t('act.more')}
              </Button>
            </p>
          ) : null}
        </div>
      ) : recent.length ? (
        <div className={styles.tw}>
          {/* The API's raw fills, one row each, in the same table (lib/data/fills: no share of the vault). */}
          <TradesTable
            rows={fillsToTradeRows(recent, vault, kindOfMode(details.state.mode))}
            limit={5}
            showVault={false}
            emptyText={t('act.noTrades')}
            now={now}
          />
          {fills.hasMore ? (
            <p className={styles.note}>
              <Button
                size="small"
                theme="secondary"
                loading={fills.loading}
                onClick={fills.more}
              >
                {t('act.more')}
              </Button>
            </p>
          ) : null}
        </div>
      ) : (
        <EmptyState title={t('act.noTrades')}>
          <p>{t('act.noTradesBody')}</p>
        </EmptyState>
      )}
      <h4>{t('act.flows')}</h4>
      {flows.length ? (
        <ul className={styles.feed}>
          {flows.map((a) => (
            <li key={`${a.txHash}-${a.kind}-${a.account}`}>
              <i className={a.kind === 'withdrawal' ? styles.out : undefined} />
              <span>
                <span className={styles.mono}>{shortAddress(a.account)}</span> {flowLabel(a)}{' '}
                <b className={styles.num}>{a.kind === 'emergency' ? '' : formatUsd(a.amount)}</b>
              </span>
              <time>{formatDay(a.time)}</time>
            </li>
          ))}
        </ul>
      ) : (
        <p className={styles.note}>{t('act.quiet')}</p>
      )}
      {feed.hasMore ? (
        <p className={styles.note}>
          <Button
            size="small"
            theme="secondary"
            loading={feed.loading}
            onClick={feed.more}
          >
            {t('act.more')}
          </Button>
        </p>
      ) : null}
      <h4>{t('act.queue')}</h4>
      <WithdrawalsPanel
        vault={vault}
        details={details}
        user={user}
      />
    </>
  );
};

export default Activity;
