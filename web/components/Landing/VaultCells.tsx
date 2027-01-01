'use client';

import React, { useEffect, useRef, useState } from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import { formatSharePriceValue } from '@/lib/utils/format';
import type { VaultStats } from '@/lib/vaults/stats';

import styles from './Landing.module.scss';

/** A vault's mode as a small tag: Public (rules checked by the contract) or API (the leader's key, trusted). */
export const ModeTag: React.FC<{ vault: Pick<VaultStats, 'mode' | 'stopped'> }> = ({ vault }) => {
  const t = useTranslations('Landing');
  const api = vault.mode === 'api';
  return (
    <>
      <span
        className={clsx(styles.tag, api && styles.tagApi)}
        title={api ? t('mode.agentHint') : undefined}
      >
        {api ? t('mode.agent') : t('mode.strict')}
      </span>
      {vault.stopped ? <span className={clsx(styles.tag, styles.tagStopped)}>{t('mode.stopped')}</span> : null}
    </>
  );
};

/**
 * A share price (USDC per share) that flashes green or red for a moment when a new read moves it; `children` is what a
 * narrow table folds in under it.
 */
export const PriceCell: React.FC<{ price: number | null; children?: React.ReactNode }> = ({ price, children }) => {
  // Which way the price last moved, until the flash has played.
  const previous = useRef(price);
  const [flash, setFlash] = useState<'up' | 'down' | null>(null);
  useEffect(() => {
    const before = previous.current;
    previous.current = price;
    if (before !== null && price !== null && price !== before) setFlash(price > before ? 'up' : 'down');
  }, [price]);
  const played = () => setFlash(null);

  return (
    <td
      className={clsx(styles.num, flash === 'up' && styles.flashUp, flash === 'down' && styles.flashDown)}
      onAnimationEnd={played}
    >
      {price === null ? '—' : formatSharePriceValue(price)}
      {children}
    </td>
  );
};
