'use client';

import React from 'react';
import { useTranslations } from 'next-intl';

import type { HyperliquidVault } from '@/lib/hooks/useHyperliquidVault';
import { formatSignedUsd, formatUsd, shortAddress } from '@/lib/utils/format';
import Badge from '@/ui/Badge/Badge';

import styles from '@/components/DepositorsPanel/DepositorsPanel.module.scss';

/** Depositors of a native Hyperliquid vault, as Hyperliquid reports them (its largest ones). */
const FollowersPanel: React.FC<{ followers: HyperliquidVault['followers'] }> = ({ followers }) => {
  const t = useTranslations('Depositors');
  if (followers.length === 0) return <p className={styles.empty}>{t('empty')}</p>;
  const usd = (value: string) => formatUsd(BigInt(Math.round(Number(value) * 1e6)));

  return (
    <table className={styles.table}>
      <thead>
        <tr>
          <th>{t('holder')}</th>
          <th className={styles.right}>{t('value')}</th>
          <th className={styles.right}>{t('pnl')}</th>
          <th className={styles.right}>{t('days')}</th>
        </tr>
      </thead>
      <tbody>
        {followers.map((follower) => (
          <tr key={follower.user}>
            <td>
              <span className={styles.holder}>
                {follower.user === 'Leader' ? <Badge tone="accent">{t('leader')}</Badge> : shortAddress(follower.user)}
              </span>
            </td>
            <td className={styles.right}>{usd(follower.vaultEquity)}</td>
            <td className={styles.right}>{formatSignedUsd(Number(follower.allTimePnl))}</td>
            <td className={styles.right}>{follower.daysFollowing}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
};

export default FollowersPanel;
