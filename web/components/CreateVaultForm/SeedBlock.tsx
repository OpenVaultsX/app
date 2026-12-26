'use client';

import React from 'react';
import { useTranslations } from 'next-intl';
import { formatUnits } from 'viem';

import { MIN_SEED_USDC } from '@/lib/types/vault';
import { formatUsd, USDC_DECIMALS } from '@/lib/utils/format';
import Slider from '@/ui/Slider/Slider';

import styles from './CreateVaultForm.module.scss';

/** The leader's own deposit, with the wallet balance and a Max link. */
const SeedBlock: React.FC<{
  value: number;
  /** The wallet's USDC on HyperEVM; undefined until it loads. */
  balance: bigint | undefined;
  onChange: (value: number) => void;
  error?: string;
}> = ({ value, balance, onChange, error }) => {
  const t = useTranslations('CreateVault');
  // The deposit slider runs from the platform's minimum to the wallet's balance (or a round figure before it loads).
  const balanceUsdc = Math.floor(Number(formatUnits(balance ?? 0n, USDC_DECIMALS)));
  const seedMax = Math.max(10_000, balanceUsdc);

  return (
    <div className={styles.block}>
      <Slider
        label={t('seed')}
        value={value}
        onChange={onChange}
        min={MIN_SEED_USDC}
        max={seedMax}
        step={1}
        unit="USDC"
        boxed
        error={error}
      />
      <div className={styles.seedFoot}>
        <p className={styles.hint}>{t('seedHint')}</p>
        {balance !== undefined ? (
          <span className={styles.balance}>
            {t('balance', { amount: formatUsd(balance) })}
            <button
              type="button"
              className={styles.link}
              onClick={() => onChange(balanceUsdc)}
            >
              {t('max')}
            </button>
          </span>
        ) : null}
      </div>
    </div>
  );
};

export default SeedBlock;
