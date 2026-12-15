'use client';

import React from 'react';
import clsx from 'clsx';
import { useLocale, useTranslations } from 'next-intl';
import type { Address } from 'viem';

import type { ActivityItem } from '@/lib/hooks/useVaultHistory';
import { formatUsd, shortAddress } from '@/lib/utils/format';

import styles from './ActivityPanel.module.scss';

type Props = { activity: ActivityItem[]; user: Address | undefined };

/** Deposits, withdrawals and payouts from the vault's event log, newest first. */
const ActivityPanel: React.FC<Props> = ({ activity, user }) => {
  const t = useTranslations('Activity');
  const locale = useLocale();
  const date = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' });

  if (activity.length === 0) return <p className={styles.empty}>{t('empty')}</p>;

  return (
    <table className={styles.table}>
      <thead>
        <tr>
          <th>{t('when')}</th>
          <th>{t('what')}</th>
          <th>{t('who')}</th>
          <th className={styles.right}>{t('amount')}</th>
        </tr>
      </thead>
      <tbody>
        {activity.map((item) => (
          <tr key={`${item.txHash}-${item.kind}`}>
            <td className={styles.muted}>{date.format(item.time * 1000)}</td>
            <td>
              <span className={clsx(styles.kind, styles[item.kind])}>{t(`kind.${item.kind}`)}</span>
            </td>
            <td>{user && item.account.toLowerCase() === user.toLowerCase() ? t('you') : shortAddress(item.account)}</td>
            <td className={styles.right}>{item.amount > 0n ? formatUsd(item.amount) : '—'}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
};

export default ActivityPanel;
