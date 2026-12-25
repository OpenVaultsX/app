'use client';

import React from 'react';
import { useTranslations } from 'next-intl';

import { EXPOSURE_MIN_X, EXPOSURE_NONE_X } from '@/lib/types/vault';
import DotBar from '@/ui/DotBar/DotBar';

import { exposureLevel } from './formMath';
import styles from './CreateVaultForm.module.scss';

/**
 * The exposure cap (Public vaults): all open perp positions together at most this many times the vault's value,
 * fixed for the vault's life. 50x means no cap (the contract skips the check). Read out as the risk level depositors
 * see beside it.
 */
const ExposureField: React.FC<{ value: number; onChange: (value: number) => void }> = ({ value, onChange }) => {
  const t = useTranslations('CreateVault');
  const level = exposureLevel(value);
  const none = value >= EXPOSURE_NONE_X;
  return (
    <div className={styles.block}>
      <div className={styles.blockHead}>
        <label
          className={styles.label}
          htmlFor="maxExposureX"
        >
          {t('exposure')}
        </label>
      </div>
      <div className={styles.exposure}>
        <div className={styles.exposureHead}>
          <b>{none ? t('exposureNone') : t('exposureValue', { x: value })}</b>
          <DotBar
            value={level}
            max={4}
            steps={4}
            rows={2}
            tone={level >= 3 ? 'warn' : 'accent'}
            label={t('exposureRisk')}
            text={t(`exposureLevel${level}`)}
          />
          <span>{t(`exposureLevel${level}`)}</span>
        </div>
        <input
          id="maxExposureX"
          type="range"
          min={EXPOSURE_MIN_X}
          max={EXPOSURE_NONE_X}
          step={1}
          value={value}
          aria-valuetext={none ? t('exposureNone') : t('exposureValue', { x: value })}
          onChange={(event) => onChange(Number(event.target.value))}
        />
        <div className={styles.exposureScale}>
          <span>{t('exposureValue', { x: EXPOSURE_MIN_X })}</span>
          <span>{t('exposureNone')}</span>
        </div>
        <p className={styles.hint}>{none ? t('exposureNoneHint') : t('exposureHint', { x: value })}</p>
      </div>
    </div>
  );
};

export default ExposureField;
