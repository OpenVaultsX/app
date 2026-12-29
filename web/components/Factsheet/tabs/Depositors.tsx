'use client';

import React from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import { feeHolders } from '@/lib/config/network';

import { holderResultsOf, holderRowsOf, useAllDepositors, type HolderRow } from '@/lib/data';

import {
  formatDay,
  formatFraction,
  formatSignedFraction,
  formatUsdValue,
  sharesToNumber,
  shortAddress,
  usdcToNumber,
} from '@/lib/utils/format';

import { kindOfMode } from '@/lib/vaults/kinds';

import { depositorFigures, holderResults } from '@/lib/vaults/stats';

import DotBar from '@/ui/DotBar/DotBar';
import EmptyState from '@/ui/EmptyState/EmptyState';
import InfoTip from '@/ui/InfoTip/InfoTip';

import styles from '../Factsheet.module.scss';

import type { Props } from './props';

const Depositors: React.FC<Props> = ({ vault, details, history, stat }) => {
  const t = useTranslations('Factsheet');
  const price = details.sharePrice ? sharesToNumber(details.sharePrice) : 0;
  // The depositors through the data-source protocol (lib/data): the full record where a source has one, else the
  // event log the page read.
  const rows = useAllDepositors({
    address: vault,
    kind: kindOfMode(details.state.mode),
    leader: details.state.leader,
    price,
  });
  const results = rows
    ? holderResultsOf(rows)
    : history
      ? holderResults(history.holderEvents, price, details.state.leader, feeHolders)
      : [];
  const figures = depositorFigures(results);
  const tvl = stat?.tvl ?? usdcToNumber(details.netAssets ?? 0n);
  // The leader's row first (the seed and later deposits), the ten largest depositors, the platform's fee shares last.
  const holders: HolderRow[] = rows ? holderRowsOf(rows) : results.map((r) => ({ ...r, role: 'depositor' as const }));
  const top = [
    ...holders.filter((h) => h.role === 'leader'),
    ...holders.filter((h) => h.role === 'depositor').slice(0, 10),
    ...holders.filter((h) => h.role === 'platform'),
  ];
  const largest = Math.max(1, ...top.map((h) => h.value));
  if (!history && !rows) return <p className={styles.note}>{t('dep.loading')}</p>;
  if (!results.length)
    return (
      <EmptyState title={t('dep.none')}>
        <p>{t('dep.noneBody')}</p>
      </EmptyState>
    );
  return (
    <>
      <p className={styles.sumline}>
        {t('dep.sum', {
          count: results.length,
          inProfit: formatFraction(figures.inProfit, 0),
          median: formatSignedFraction(figures.median, 1),
        })}{' '}
        <InfoTip label={t('dep.methodAbout')}>{t('dep.method')}</InfoTip>
      </p>
      <div className={styles.tw}>
        <table className={styles.tbl}>
          <thead>
            <tr>
              <th>{t('dep.wallet')}</th>
              <th className={styles.n}>{t('dep.since')}</th>
              <th className={styles.n}>{t('dep.value')}</th>
              <th>{t('dep.share')}</th>
              <th className={styles.n}>{t('dep.result')}</th>
            </tr>
          </thead>
          <tbody>
            {top.map((r) => {
              const share = tvl ? r.value / tvl : 0;
              return (
                <tr key={r.account}>
                  <td
                    className={styles.mono}
                    title={r.account}
                  >
                    {r.role === 'depositor' ? shortAddress(r.account) : t(`dep.${r.role}`)}
                  </td>
                  <td className={styles.n}>{r.since ? formatDay(r.since) : '—'}</td>
                  <td className={styles.n}>{formatUsdValue(r.value)}</td>
                  <td>
                    <div className={styles.dcell}>
                      <DotBar
                        value={r.value}
                        max={largest}
                        label={t('dep.shareLabel')}
                        text={t('dep.shareText', { pct: formatFraction(share, 2) })}
                      />
                      <span className={styles.num}>{formatFraction(share, 1)}</span>
                    </div>
                  </td>
                  <td className={clsx(styles.n, r.putIn > 0 && (r.result >= 0 ? styles.up : styles.dn))}>
                    {r.putIn > 0 ? formatSignedFraction(r.result, 1) : '—'}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
};

export default Depositors;
