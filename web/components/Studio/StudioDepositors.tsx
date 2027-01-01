'use client';

import React, { useState } from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import type { HolderRow } from '@/lib/data';
import { formatDay, formatFraction, formatSignedFraction, formatUsdValue, shortAddress } from '@/lib/utils/format';
import EmptyState from '@/ui/EmptyState/EmptyState';
import InfoTip from '@/ui/InfoTip/InfoTip';

import { sortHolders, type Sort, type SortKey } from './sortHolders';
import styles from './Studio.module.scss';

/** Everyone holding shares: the leader pinned first, the depositors sorted, the platform's fee shares last; first
 *  deposit, net put in, value now, result. The header's figures count the depositors only. */
const StudioDepositors: React.FC<{
  rows: HolderRow[];
  depositors: number;
  inProfit: number | null;
  median: number | null;
}> = ({ rows: all, depositors, inProfit, median }) => {
  const t = useTranslations('Studio');
  // By value, largest first, until a header is clicked (again: the other way).
  const [sort, setSort] = useState<Sort>({ key: 'value', asc: false });
  const rows = sortHolders(all, sort);
  const sortBy = (key: SortKey) => setSort((s) => ({ key, asc: s.key === key ? !s.asc : false }));
  const th = (key: SortKey, label: string) => (
    <th
      className={styles.n}
      aria-sort={sort.key === key ? (sort.asc ? 'ascending' : 'descending') : 'none'}
    >
      <button
        type="button"
        onClick={() => sortBy(key)}
      >
        {label}
        {sort.key === key ? (sort.asc ? ' ↑' : ' ↓') : ''}
      </button>
    </th>
  );
  return (
    <section className={styles.card}>
      <header>
        <h3>{t('dep.title')}</h3>
        <span className={clsx(styles.note, styles.r)}>
          {inProfit === null
            ? t('dep.count', { count: depositors })
            : t('dep.sum', {
                count: depositors,
                inProfit: formatFraction(inProfit, 0),
                median: formatSignedFraction(median, 1),
              })}{' '}
          <InfoTip label={t('dep.about')}>{t('dep.note')}</InfoTip>
        </span>
      </header>
      <div className={clsx(styles.cb, styles.tw)}>
        {rows.length ? (
          <table className={styles.tbl}>
            <thead>
              <tr>
                <th>{t('dep.wallet')}</th>
                {th('since', t('dep.since'))}
                {th('putIn', t('dep.putIn'))}
                {th('value', t('dep.value'))}
                {th('result', t('dep.result'))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.account}>
                  <td
                    className={styles.mono}
                    title={r.account}
                  >
                    {r.role === 'depositor' ? shortAddress(r.account) : t(`dep.${r.role}`)}
                  </td>
                  <td className={styles.n}>{r.since ? formatDay(r.since) : '—'}</td>
                  <td className={styles.n}>{r.putIn > 0 ? formatUsdValue(r.putIn - r.takenOut) : '—'}</td>
                  <td className={styles.n}>{formatUsdValue(r.value)}</td>
                  <td className={clsx(styles.n, r.putIn > 0 && (r.earned >= 0 ? styles.up : styles.dn))}>
                    {r.putIn > 0 ? formatSignedFraction(r.result, 1) : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <EmptyState title={t('dep.none')}>
            <p>{t('dep.noneBody')}</p>
          </EmptyState>
        )}
      </div>
    </section>
  );
};

export default StudioDepositors;
