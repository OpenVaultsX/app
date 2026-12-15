'use client';

import React from 'react';
import { useTranslations } from 'next-intl';
import type { Address } from 'viem';

import { deployment } from '@/lib/config/network';
import type { Depositor } from '@/lib/hooks/useVaultHistory';
import { formatShares, formatUsd, shortAddress } from '@/lib/utils/format';
import { sharesValue } from '@/lib/vaults/math';
import Badge from '@/ui/Badge/Badge';

import styles from './DepositorsPanel.module.scss';

type Props = {
  depositors: Depositor[];
  supply: bigint;
  sharePrice: bigint | null;
  leader: Address;
  user: Address | undefined;
};

const same = (a: string | undefined, b: string | undefined) => Boolean(a && b && a.toLowerCase() === b.toLowerCase());

/** Who holds the vault, from share transfers. The leader's stake is what they have at risk alongside depositors. */
const DepositorsPanel: React.FC<Props> = ({ depositors, supply, sharePrice, leader, user }) => {
  const t = useTranslations('Depositors');
  if (depositors.length === 0) return <p className={styles.empty}>{t('empty')}</p>;

  return (
    <table className={styles.table}>
      <thead>
        <tr>
          <th>{t('holder')}</th>
          <th className={styles.right}>{t('shares')}</th>
          <th className={styles.right}>{t('stake')}</th>
          <th className={styles.right}>{t('value')}</th>
        </tr>
      </thead>
      <tbody>
        {depositors.map(({ account, shares }) => (
          <tr key={account}>
            <td>
              <span className={styles.holder}>
                {shortAddress(account)}
                {same(account, leader) ? <Badge tone="accent">{t('leader')}</Badge> : null}
                {same(account, deployment?.feeRouter) ? <Badge tone="neutral">{t('platform')}</Badge> : null}
                {same(account, user) ? <Badge tone="neutral">{t('you')}</Badge> : null}
              </span>
            </td>
            <td className={styles.right}>{formatShares(shares)}</td>
            <td className={styles.right}>
              {supply > 0n ? `${((Number(shares) / Number(supply)) * 100).toFixed(2)}%` : '—'}
            </td>
            <td className={styles.right}>{sharePrice !== null ? formatUsd(sharesValue(shares, sharePrice)) : '—'}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
};

export default DepositorsPanel;
