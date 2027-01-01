'use client';

import React from 'react';
import { useTranslations } from 'next-intl';

import { formatUsd } from '@/lib/utils/format';

import FundWallet from './FundWallet';
import styles from './FundWallet.module.scss';
import { useUsdcShortfall } from './useUsdcShortfall';

/** Under a deposit form: the wallet has no USDC on HyperEVM, or less than typed, and where to get it. */
const UsdcShortfall: React.FC<{ amount: bigint }> = ({ amount }) => {
  const t = useTranslations('Funding');
  const { usdc } = useUsdcShortfall(amount);
  if (usdc === null) return null;

  return (
    <div className={styles.shortfall}>
      <span>{usdc === 0n ? t('none') : t('short', { balance: formatUsd(usdc) })}</span>
      <FundWallet variant="link" />
    </div>
  );
};

export default UsdcShortfall;
