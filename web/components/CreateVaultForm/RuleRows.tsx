'use client';

import React from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';
import type { UseFormReturn } from 'react-hook-form';

import type { CreateVaultFormValues } from '@/lib/types/vault';
import Input from '@/ui/Input/Input';

import { pctRanges, type Limits, type PctKey } from './formMath';
import styles from './CreateVaultForm.module.scss';

type Props = {
  form: UseFormReturn<CreateVaultFormValues>;
  limit: Limits;
  keys: readonly PctKey[];
  fieldError: (key: keyof CreateVaultFormValues) => string | undefined;
};

/** Settings as rows: what each one is and why, a typed number within the platform's bounds, quick presets. */
const RuleRows: React.FC<Props> = ({ form, limit, keys, fieldError }) => {
  const t = useTranslations('CreateVault');
  const ranges = pctRanges(limit);
  const text: Record<PctKey, { label: string; hint: string }> = {
    entryFeePct: { label: t('entryFee'), hint: t('entryFeeHint') },
    closeFeePct: { label: t('closeFee'), hint: t('closeFeeHint') },
    minLeaderSharePct: { label: t('minLeaderShare'), hint: t('minLeaderShareHint') },
    closeSlippagePct: { label: t('closeSlippage'), hint: t('closeSlippageHint') },
    priceBandPct: { label: t('priceBand'), hint: t('priceBandHint') },
    maxOrderNotionalPct: { label: t('maxOrder'), hint: t('maxOrderHint') },
    lockupHours: { label: t('lockup'), hint: t('lockupHint') },
    liquidityBufferPct: { label: t('liquidityBuffer'), hint: t('liquidityBufferHint') },
    maxDrawdownPct: { label: t('drawdown'), hint: t('drawdownHint') },
  };
  return (
    <div className={styles.advRows}>
      {keys.map((key) => {
        const range = ranges[key];
        return (
          <PercentRow
            key={key}
            id={key}
            {...text[key]}
            min={range.min}
            max={range.max}
            step={range.step}
            presets={range.presets}
            unit={'unit' in range ? range.unit : '%'}
            value={form.watch(key)}
            onChange={(value) => form.setValue(key, value, { shouldValidate: true })}
            error={fieldError(key)}
          />
        );
      })}
    </div>
  );
};

/** One row: what it is and why on the left, a typed number with quick presets on the right. */
const PercentRow: React.FC<{
  id: string;
  label: string;
  hint: string;
  min: number;
  max: number;
  step: number;
  presets: readonly number[];
  unit: string;
  value: number;
  onChange: (value: number) => void;
  error?: string;
}> = ({ id, label, hint, min, max, step, presets, unit, value, onChange, error }) => (
  <div className={styles.advRow}>
    <div className={styles.advLabel}>
      <span>{label}</span>
      <p>{hint}</p>
    </div>
    <div className={styles.percent}>
      <Input
        id={id}
        type="number"
        aria-label={label}
        suffix={unit}
        min={min}
        max={max}
        step={step}
        value={Number.isFinite(value) ? value : ''}
        onChange={(event) => onChange(Number(event.target.value))}
        error={error}
      />
      <div className={styles.presets}>
        {presets
          .filter((preset) => preset >= min && preset <= max)
          .map((preset) => (
            <button
              key={preset}
              type="button"
              aria-pressed={value === preset}
              className={clsx(styles.preset, value === preset && styles.presetOn)}
              onClick={() => onChange(preset)}
            >
              {preset}
              {unit}
            </button>
          ))}
      </div>
    </div>
  </div>
);

export default RuleRows;
