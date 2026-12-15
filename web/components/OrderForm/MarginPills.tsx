'use client';

import React from 'react';
import { useTranslations } from 'next-intl';

import { isLocal } from '@/lib/config/network';

import LeverageDialog from './LeverageDialog';
import styles from './OrderForm.module.scss';

type Props = {
  coin: string;
  /** The market's current leverage, null while unknown. */
  leverage: number | null;
  maxLeverage: number;
  strict: boolean;
  isLeader: boolean;
  /** The vault has a way to place orders and set leverage. */
  ready: boolean;
  emergency: boolean;
  onConfirm: (leverage: number) => Promise<void>;
};

/** A perp's margin mode and leverage, the leverage opening its dialog. */
const MarginPills: React.FC<Props> = ({
  coin,
  leverage,
  maxLeverage,
  strict,
  isLeader,
  ready,
  emergency,
  onConfirm,
}) => {
  const t = useTranslations('OrderForm');
  const blocked = strict
    ? t('leverageFixed')
    : !isLeader
      ? t('leaderOnly')
      : !ready
        ? t(isLocal ? 'noLocalKey' : 'noKey')
        : emergency
          ? t('emergencyBlocked')
          : null;

  return (
    <div className={styles.pills}>
      <span
        className={styles.pill}
        title={t('crossHint')}
      >
        {t('cross')}
      </span>
      <LeverageDialog
        coin={coin}
        current={leverage ?? maxLeverage}
        max={maxLeverage}
        blocked={blocked}
        onConfirm={onConfirm}
        trigger={(open) => (
          <button
            type="button"
            className={styles.pill}
            onClick={open}
          >
            {leverage !== null ? `${leverage}x` : '—'}
          </button>
        )}
      />
    </div>
  );
};

export default MarginPills;
