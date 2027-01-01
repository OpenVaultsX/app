'use client';

import React from 'react';

import { useTranslations } from 'next-intl';

import TradesTable from '@/components/Trades/TradesTable';

import WithdrawalsPanel from '@/components/WithdrawalsPanel/WithdrawalsPanel';

import { formatDay, formatUsd, shortAddress } from '@/lib/utils/format';

import Button from '@/ui/Button/Button';
import EmptyState from '@/ui/EmptyState/EmptyState';

import styles from '../Factsheet.module.scss';

import type { Props } from './props';
import { useActivityTab } from './useActivityTab';

const Activity: React.FC<Props> = ({ vault, details, user }) => {
  const t = useTranslations('Factsheet');
  const tr = useTranslations('StopReason');
  const vm = useActivityTab(vault, details);
  const flowLabel = (a: (typeof vm.flows)[number]) => {
    const reason = vm.stopReasonOf(a);
    return reason ? tr(reason) : t(`act.kind.${a.kind}`);
  };
  return (
    <>
      {vm.viaIndexer ? (
        <div
          className={styles.tw}
          title={t('act.tradesHint')}
        >
          <TradesTable
            rows={vm.trades.answered ? vm.trades.rows : null}
            limit={5}
            showVault={false}
            emptyText={t('act.noTradesIdx')}
            now={vm.now}
          />
          {vm.trades.hasMore ? (
            <p className={styles.note}>
              <Button
                size="small"
                theme="secondary"
                loading={vm.trades.loading}
                onClick={vm.trades.more}
              >
                {t('act.more')}
              </Button>
            </p>
          ) : null}
        </div>
      ) : vm.hasFills ? (
        <div className={styles.tw}>
          {/* The API's raw fills, one row each, in the same table (lib/data/fills: no share of the vault). */}
          <TradesTable
            rows={vm.fillRows()}
            limit={5}
            showVault={false}
            emptyText={t('act.noTrades')}
            now={vm.now}
          />
          {vm.fills.hasMore ? (
            <p className={styles.note}>
              <Button
                size="small"
                theme="secondary"
                loading={vm.fills.loading}
                onClick={vm.fills.more}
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
      {vm.flows.length ? (
        <ul className={styles.feed}>
          {vm.flows.map((a) => (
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
      {vm.feed.hasMore ? (
        <p className={styles.note}>
          <Button
            size="small"
            theme="secondary"
            loading={vm.feed.loading}
            onClick={vm.feed.more}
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
