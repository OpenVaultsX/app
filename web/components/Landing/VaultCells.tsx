'use client';

import React, { useEffect, useRef, useState } from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import { formatSharePrice } from '@/lib/utils/format';
import type { ListedVault } from '@/lib/vaults/listing';

import styles from './Landing.module.scss';

/** A vault's mode as a small tag: Public (rules checked by the contract) or API (the leader's key, trusted). */
export const ModeTag: React.FC<{ vault: ListedVault; className?: string }> = ({ vault, className }) => {
  const t = useTranslations('Landing');
  const api = vault.tags.includes('agent');
  return (
    <>
      <span
        className={clsx(styles.tag, api && styles.tagApi, className)}
        title={api ? t('mode.agentHint') : undefined}
      >
        {api ? t('mode.agent') : t('mode.strict')}
      </span>
      {vault.tags.includes('stopped') ? (
        <span className={clsx(styles.tag, styles.tagStopped, className)}>{t('mode.stopped')}</span>
      ) : null}
    </>
  );
};

/** A share price that flashes green or red for a moment when a new read moves it. */
export const PriceCell: React.FC<{ price: bigint | null; className?: string }> = ({ price, className }) => {
  const previous = useRef(price);
  const [flash, setFlash] = useState<'up' | 'down' | null>(null);

  useEffect(() => {
    const before = previous.current;
    previous.current = price;
    if (before !== null && price !== null && price !== before) setFlash(price > before ? 'up' : 'down');
  }, [price]);

  return (
    <td
      className={clsx(styles.num, className, flash === 'up' && styles.flashUp, flash === 'down' && styles.flashDown)}
      onAnimationEnd={() => setFlash(null)}
    >
      {price === null ? '—' : formatSharePrice(price)}
    </td>
  );
};
