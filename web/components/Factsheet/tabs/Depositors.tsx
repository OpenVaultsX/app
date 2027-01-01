'use client';

import React from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import { formatDay, formatFraction, formatSignedFraction, formatUsdValue, shortAddress } from '@/lib/utils/format';

import DotBar from '@/ui/DotBar/DotBar';
import EmptyState from '@/ui/EmptyState/EmptyState';
import InfoTip from '@/ui/InfoTip/InfoTip';

import styles from '../Factsheet.module.scss';

import type { Props } from './props';
import { useDepositorsTab } from './useDepositorsTab';

const Depositors: React.FC<Props> = ({ vault, details, history, stat }) => {
  const t = useTranslations('Factsheet');
  const vm = useDepositorsTab(vault, details, history, stat);
  if (vm.loading) return <p className={styles.note}>{t('dep.loading')}</p>;
  if (!vm.count)
    return (
      <EmptyState title={t('dep.none')}>
        <p>{t('dep.noneBody')}</p>
      </EmptyState>
    );
  return (
    <>
      <p className={styles.sumline}>
        {t('dep.sum', {
          count: vm.count,
          inProfit: formatFraction(vm.figures.inProfit, 0),
          median: formatSignedFraction(vm.figures.median, 1),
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
            {vm.top.map((r) => {
              const share = vm.shareOf(r.value);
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
                        max={vm.largest}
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
