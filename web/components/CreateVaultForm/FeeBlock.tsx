'use client';

import React from 'react';
import { useTranslations } from 'next-intl';

import Slider from '@/ui/Slider/Slider';

import { FEE_MARKS } from './formMath';
import styles from './CreateVaultForm.module.scss';

/** The performance-fee slider, up to what the platform allows. */
const FeeBlock: React.FC<{ value: number; max: number; onChange: (value: number) => void; error?: string }> = ({
  value,
  max,
  onChange,
  error,
}) => {
  const t = useTranslations('CreateVault');
  const marks = FEE_MARKS.filter((mark) => mark <= max);

  return (
    <div className={styles.block}>
      <Slider
        label={t('feeLabel')}
        value={value}
        onChange={onChange}
        min={0}
        max={max}
        step={1}
        marks={marks}
        error={error}
      />
      <p className={styles.hint}>{t('feeHint', { max: `${max}%` })}</p>
    </div>
  );
};

export default FeeBlock;
