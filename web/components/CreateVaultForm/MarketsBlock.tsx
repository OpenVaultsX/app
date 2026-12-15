'use client';

import React from 'react';
import { useTranslations } from 'next-intl';

import type { Market } from '@/lib/types/market';

import MarketPicker from './MarketPicker';
import styles from './CreateVaultForm.module.scss';

type Props = {
  markets: readonly Market[];
  allowedSpots: ReadonlyMap<number, number>;
  allowedHip3: ReadonlySet<number>;
  selected: readonly number[];
  onChange: (next: number[]) => void;
  /** Whether the picker is open; kept by the form so it survives a mode switch. */
  editing: boolean;
  onEditing: (editing: boolean) => void;
  invalid: boolean;
  shortLabel: (asset: number) => string;
};

/** Strict mode's market list: chips of the chosen markets, or the picker while editing. */
const MarketsBlock: React.FC<Props> = ({
  markets,
  allowedSpots,
  allowedHip3,
  selected,
  onChange,
  editing,
  onEditing,
  invalid,
  shortLabel,
}) => {
  const t = useTranslations('CreateVault');

  return (
    <div className={styles.block}>
      <div className={styles.blockHead}>
        <span className={styles.label}>{t('marketsLabel')}</span>
        <button
          type="button"
          className={styles.link}
          onClick={() => onEditing(!editing)}
        >
          {editing ? t('marketsDone') : t('marketsEdit')}
        </button>
      </div>
      {editing ? (
        <MarketPicker
          markets={markets}
          allowedSpots={allowedSpots}
          allowedHip3={allowedHip3}
          selected={selected}
          onChange={onChange}
          error={invalid ? t('pickMarkets') : undefined}
        />
      ) : (
        <>
          <div className={styles.chips}>
            {selected.map((asset) => (
              <span
                key={asset}
                className={styles.chip}
              >
                {shortLabel(asset)}
              </span>
            ))}
            <button
              type="button"
              className={styles.addChip}
              onClick={() => onEditing(true)}
            >
              {t('marketsAdd')}
            </button>
          </div>
          {invalid ? <p className={styles.error}>{t('pickMarkets')}</p> : null}
        </>
      )}
    </div>
  );
};

export default MarketsBlock;
