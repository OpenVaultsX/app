'use client';

import React from 'react';
import { useTranslations } from 'next-intl';
import type { Address } from 'viem';

import type { VaultAlert, VaultMoneyRow } from '@/lib/data';
import { formatCoinAmount, formatDateTime, formatUsdValue, shortAddress } from '@/lib/utils/format';
import Button from '@/ui/Button/Button';

import styles from './MoneyPanel.module.scss';
import { useMoneyPanel } from './useMoneyPanel';

type Props = { vault: Address; kind: 'public' | 'api'; isLeader: boolean };

/**
 * Where the vault's money is and which permissionless call moves it towards the withdrawals waiting for it, from the
 * vault's record (lib/data). Only the indexer has a money map, and only while it is
 * fresh: the panel renders when the record carries one. The contract decides, this panel only points. Leader-only
 * alerts show to the connected leader.
 */
const MoneyPanel: React.FC<Props> = ({ vault, kind, isLeader }) => {
  const t = useTranslations('MoneyPanel');
  const vm = useMoneyPanel({ vault, kind, isLeader });
  const { money, offered, stated, alerts } = vm;
  if (!money) return null;

  const time = (s: number) => formatDateTime(s * 1000);
  const where = (w: string | null | undefined) => (w && w.startsWith('0x') ? shortAddress(w) : (w ?? ''));
  const amount = (row: VaultMoneyRow) =>
    row.usd !== null
      ? formatUsdValue(row.usd)
      : row.amount !== undefined
        ? `${formatCoinAmount(row.amount, 4)} HYPE`
        : '—';

  const vars = (x: { usd?: number; where?: string | null; until?: number; detail?: string }) => ({
    usd: formatUsdValue(x.usd ?? 0),
    where: where(x.where),
    until: x.until ? time(x.until) : '',
    detail: x.detail ?? '',
  });

  return (
    <section
      className={styles.box}
      aria-label={t('title')}
    >
      <div className={styles.head}>
        <h3>{t('title')}</h3>
        <span className={styles.muted}>{t('asOf', { time: time(money.asOf) })}</span>
      </div>
      <table className={styles.table}>
        <thead>
          <tr>
            <th scope="col">{t('col.place')}</th>
            <th scope="col">{t('col.mover')}</th>
            <th
              scope="col"
              className={styles.num}
            >
              {t('col.amount')}
            </th>
          </tr>
        </thead>
        <tbody>
          {money.rows.map((row, i) => (
            <tr key={`${row.place}-${row.where ?? ''}-${i}`}>
              <th scope="row">
                {t(`place.${row.place}`, { where: where(row.where) })}
                {row.counted || row.place === 'gasHype' ? null : (
                  <span className={styles.muted}> ({t('notCounted')})</span>
                )}
              </th>
              <td className={styles.muted}>{t(`mover.${row.mover}`, { until: row.until ? time(row.until) : '' })}</td>
              <td className={styles.num}>{amount(row)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {money.queue && money.queue.owedUsd > 0 ? (
        <p className={styles.sub}>
          {t('queue', {
            owed: formatUsdValue(money.queue.owedUsd),
            count: money.queue.items.length,
            short: formatUsdValue(money.queue.shortfallUsd),
          })}
        </p>
      ) : null}
      {offered.length || stated.length ? (
        <>
          <h4 className={styles.sub}>{t('actions')}</h4>
          <ul className={styles.list}>
            {offered.map((a, i) => (
              <li
                key={`${a.code}-${i}`}
                className={styles.item}
              >
                <div>
                  <p>{t(`action.${a.code}`, vars(a))}</p>
                  {a.repeat ? <p className={styles.sub}>{t('repeat')}</p> : null}
                </div>
                <Button
                  size="small"
                  theme="secondary"
                  loading={vm.pending}
                  onClick={() => vm.send(a)}
                >
                  {t('cta')}
                </Button>
              </li>
            ))}
            {stated.map((a, i) => (
              <li
                key={`${a.code}-s-${i}`}
                className={styles.item}
              >
                <div>
                  <p>{t(`action.${a.code}`, vars(a))}</p>
                  <p className={styles.sub}>{a.stops ? t('stops') : t('elsewhere')}</p>
                </div>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {alerts.length ? (
        <>
          <h4 className={styles.sub}>{isLeader ? t('alertsLeader') : t('alerts')}</h4>
          <ul className={styles.list}>
            {alerts.map((a: VaultAlert, i) => (
              <li
                key={`${a.code}-${i}`}
                className={styles.item}
              >
                <p>{t(`alert.${a.code}`, vars(a))}</p>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      <p className={styles.note}>{t('note')}</p>
    </section>
  );
};

export default MoneyPanel;
