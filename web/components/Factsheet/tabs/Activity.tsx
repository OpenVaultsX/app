'use client';

import React from 'react';

import { useTranslations } from 'next-intl';

import TradesTable, { useTradesClock } from '@/components/Trades/TradesTable';

import WithdrawalsPanel from '@/components/WithdrawalsPanel/WithdrawalsPanel';

import { useActivity, useFills, useTrades } from '@/lib/data';

import { DATE_LOCALE, formatDay, formatUsd, formatUsdValue, shortAddress } from '@/lib/utils/format';

import Button from '@/ui/Button/Button';

import styles from '../Factsheet.module.scss';

import type { Props } from './props';

const Activity: React.FC<Props> = ({ vault, details, user }) => {
  const t = useTranslations('Factsheet');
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
          <table className={styles.tbl}>
            <thead>
              <tr>
                <th>{t('act.market')}</th>
                <th>{t('act.dir')}</th>
                <th className={styles.n}>{t('act.notional')}</th>
                <th className={styles.n}>{t('act.when')}</th>
              </tr>
            </thead>
            <tbody>
              {recent.map((f, i) => (
                <tr key={`${f.hash ?? i}-${i}`}>
                  <td>{f.coin}</td>
                  <td className={f.side === 'B' ? styles.up : styles.dn}>{f.dir}</td>
                  <td className={styles.n}>{formatUsdValue(f.px * f.sz)}</td>
                  <td className={styles.n}>{f.time ? new Date(f.time).toLocaleString(DATE_LOCALE) : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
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
        <div className={styles.empty}>
          <h3>{t('act.noTrades')}</h3>
          <p>{t('act.noTradesBody')}</p>
        </div>
      )}
      <h4>{t('act.flows')}</h4>
      {flows.length ? (
        <ul className={styles.feed}>
          {flows.map((a) => (
            <li key={`${a.txHash}-${a.kind}-${a.account}`}>
              <i className={a.kind === 'withdrawal' ? styles.out : undefined} />
              <span>
                <span className={styles.mono}>{shortAddress(a.account)}</span> {t(`act.kind.${a.kind}`)}{' '}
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
