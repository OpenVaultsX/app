'use client';

import React from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import { vaultConstants } from '@/lib/contracts/generated/constants';
import { TradingMode } from '@/lib/types/vault';

import ModeCompare from './ModeCompare';
import styles from './CreateVaultForm.module.scss';

/** The trading-mode radio pair, with the side-by-side comparison next to it. */
const ModeChoice: React.FC<{ mode: TradingMode; onPick: (mode: TradingMode) => void }> = ({ mode, onPick }) => {
  const t = useTranslations('CreateVault');
  const modes = [
    {
      mode: TradingMode.Strict,
      title: t('modePublic'),
      hint: t('modePublicLine', { max: Number(vaultConstants.MAX_ACTIVE) }),
    },
    { mode: TradingMode.Agent, title: t('modeFriends'), hint: t('modeApiLine') },
  ];

  return (
    <div className={styles.modeBlock}>
      <div
        className={styles.modes}
        role="radiogroup"
        aria-label={t('trading')}
      >
        {modes.map((option) => (
          <button
            key={option.mode}
            type="button"
            role="radio"
            aria-checked={mode === option.mode}
            className={clsx(styles.mode, mode === option.mode && styles.modeOn)}
            onClick={() => onPick(option.mode)}
          >
            <span className={styles.radio} />
            <span className={styles.modeText}>
              <strong>{option.title}</strong>
              <span>{option.hint}</span>
            </span>
          </button>
        ))}
      </div>
      <ModeCompare
        current={mode}
        onPick={onPick}
      />
    </div>
  );
};

export default ModeChoice;
