'use client';

import React from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import type { VaultSuspicion } from '@/lib/hooks/useVaultSuspicion';
import { DATE_LOCALE, formatCompactUsd } from '@/lib/utils/format';

import styles from './SuspicionNotice.module.scss';

/** What the vault's API key did besides trading, with how often, when and how much. Nothing when it did nothing. */
const SuspicionNotice: React.FC<{ suspicion: VaultSuspicion }> = ({ suspicion }) => {
  const t = useTranslations('Suspicion');
  if (suspicion.level === 'none') return null;
  const date = (ms: number) =>
    new Date(ms).toLocaleDateString(DATE_LOCALE, { day: 'numeric', month: 'short', year: 'numeric' });
  return (
    <section
      className={clsx(styles.box, styles[suspicion.level])}
      aria-label={t(`${suspicion.level}.title`)}
    >
      <strong>{t(`${suspicion.level}.title`)}</strong>
      <p className={styles.lead}>{t(`${suspicion.level}.lead`)}</p>
      <ul className={styles.list}>
        {suspicion.reasons.map((reason) => (
          <li key={reason.code}>
            <span>
              {t(`reason.${reason.code}`)}
              {reason.usd !== null && reason.usd > 0 ? ` (${formatCompactUsd(reason.usd)})` : ''}
            </span>
            <span className={styles.when}>
              {reason.lastAt !== null ? t('seen', { count: reason.count, date: date(reason.lastAt) }) : t('now')}
            </span>
          </li>
        ))}
      </ul>
      <p className={styles.note}>{t('note')}</p>
    </section>
  );
};

export default SuspicionNotice;
