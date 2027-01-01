'use client';

import React from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';
import type { Address } from 'viem';

import WithdrawProgress from '@/components/Ticket/WithdrawProgress';
import { shortAddress } from '@/lib/utils/format';

import styles from './Portfolio.module.scss';
import { useVaultWithdrawals } from './usePortfolio';

/** Withdrawals still in progress across the wallet's vaults: each vault's list, only where there is one. */
const InProgress: React.FC<{ vaults: Address[]; user: Address }> = ({ vaults, user }) => {
  const unique = [...new Set(vaults.map((v) => v.toLowerCase()))] as Address[];
  return (
    <>
      {unique.map((vault) => (
        <VaultWithdrawals
          key={vault}
          vault={vault}
          user={user}
        />
      ))}
    </>
  );
};

const VaultWithdrawals: React.FC<{ vault: Address; user: Address }> = ({ vault, user }) => {
  const t = useTranslations('Portfolio');
  const { name, flow } = useVaultWithdrawals(vault, user);
  if (!flow.items.length) return null;
  return (
    <section className={clsx(styles.card, styles.flow)}>
      <header>
        <h3>{t('progress', { name: name ?? shortAddress(vault) })}</h3>
      </header>
      <div className={styles.flowBody}>
        <WithdrawProgress flow={flow} />
      </div>
    </section>
  );
};

export default InProgress;
