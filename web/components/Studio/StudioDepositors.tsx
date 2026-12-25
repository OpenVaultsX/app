'use client';

import React, { useMemo, useState } from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import { deployment } from '@/lib/config/network';
import { useNow } from '@/lib/hooks/useNow';
import { DATE_LOCALE, formatSignedFraction, formatUsdValue, shortAddress } from '@/lib/utils/format';
import { holderResults, type HolderResult } from '@/lib/vaults/stats';
import { cohorts } from '@/lib/vaults/studio';
import DotBar from '@/ui/DotBar/DotBar';

import type { StudioProps } from './Studio';
import styles from './Studio.module.scss';

/** Holders who are not depositors: the platform's fee shares. */
const SKIP = deployment ? [deployment.feeRouter] : [];

type SortKey = 'since' | 'putIn' | 'value' | 'result';

const monthLabel = (time: number) =>
  new Date(time * 1000).toLocaleDateString(DATE_LOCALE, { month: 'short', year: '2-digit', timeZone: 'UTC' });
const dateLabel = (time: number) =>
  time ? new Date(time * 1000).toLocaleDateString(DATE_LOCALE, { day: 'numeric', month: 'short' }) : '—';

/** Depositors: everyone holding shares with what they put in and made, and monthly cohorts with who is still in. */
const StudioDepositors: React.FC<StudioProps> = ({ details, history }) => {
  const t = useTranslations('Studio');
  const now = useNow(60_000);
  const [sort, setSort] = useState<{ key: SortKey; asc: boolean }>({ key: 'value', asc: false });
  const price = details.sharePrice !== null ? Number(details.sharePrice) / 1e18 : null;
  const results = useMemo<HolderResult[]>(
    () => (history && price !== null ? holderResults(history.holderEvents, price, details.state.leader, SKIP) : []),
    [history, price, details.state.leader],
  );
  const groups = useMemo(
    () => (history ? cohorts(history.holderEvents, details.state.leader, now, 7, SKIP) : []),
    [history, details.state.leader, now],
  );
  const rows = [...results].sort((a, b) => (a[sort.key] - b[sort.key]) * (sort.asc ? 1 : -1));
  const span = Math.max(0, ...groups.map((g) => g.still.length));
  const th = (key: SortKey, label: string) => (
    <th
      className={styles.n}
      aria-sort={sort.key === key ? (sort.asc ? 'ascending' : 'descending') : 'none'}
    >
      <button
        type="button"
        onClick={() => setSort((s) => ({ key, asc: s.key === key ? !s.asc : false }))}
      >
        {label}
        {sort.key === key ? (sort.asc ? ' ↑' : ' ↓') : ''}
      </button>
    </th>
  );

  if (!history) return <p className={styles.note}>{t('loading')}</p>;

  return (
    <div className={styles.grid}>
      <section className={styles.card}>
        <header>
          <h3>{t('dep.title')}</h3>
          <span className={clsx(styles.note, styles.r)}>{t('dep.count', { count: results.length })}</span>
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
                      {shortAddress(r.account)}
                    </td>
                    <td className={styles.n}>{dateLabel(r.since)}</td>
                    <td className={styles.n}>{formatUsdValue(r.putIn - r.takenOut)}</td>
                    <td className={styles.n}>{formatUsdValue(r.value)}</td>
                    <td className={clsx(styles.n, r.earned >= 0 ? styles.up : styles.dn)}>
                      {formatSignedFraction(r.result, 1)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <div className={styles.empty}>
              <h3>{t('dep.none')}</h3>
              <p>{t('dep.noneBody')}</p>
            </div>
          )}
          <p className={styles.note}>{t('dep.note')}</p>
        </div>
      </section>
      <section className={styles.card}>
        <header>
          <h3>{t('coh.title')}</h3>
        </header>
        <div className={clsx(styles.cb, styles.tw)}>
          {groups.length ? (
            <table className={styles.coh}>
              <thead>
                <tr>
                  <th>{t('coh.first')}</th>
                  <th>{t('coh.size')}</th>
                  {Array.from({ length: span }, (_, k) => (
                    <th key={k}>{t('coh.month', { n: k })}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {groups.map((g) => (
                  <tr key={g.month}>
                    <th>{monthLabel(g.month)}</th>
                    <td className={styles.num}>{g.size}</td>
                    {Array.from({ length: span }, (_, k) =>
                      k < g.still.length ? (
                        <td key={k}>
                          <span>{Math.round(g.still[k] * 100)}%</span>
                          <DotBar
                            value={g.still[k]}
                            max={1}
                            rows={2}
                            label={t('coh.cell', { month: monthLabel(g.month), n: k })}
                            text={t('coh.cellText', { pct: Math.round(g.still[k] * 100) })}
                          />
                        </td>
                      ) : (
                        <td
                          key={k}
                          className={styles.na}
                        >
                          —
                        </td>
                      ),
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className={styles.empty}>{t('coh.none')}</p>
          )}
          <p className={styles.note}>{t('coh.note')}</p>
        </div>
      </section>
    </div>
  );
};

export default StudioDepositors;
