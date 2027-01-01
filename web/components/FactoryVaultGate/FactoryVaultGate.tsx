'use client';

import React from 'react';
import { useTranslations } from 'next-intl';
import type { Address } from 'viem';

import { Link } from '@/i18n/routing';

import { useFactoryVaultGate } from './useFactoryVaultGate';
import styles from './FactoryVaultGate.module.scss';

/**
 * Renders the vault page or terminal only for a vault one of this site's factories created (the current platform's or
 * an earlier one's). Any other address from a link gets a warning and nothing to deposit into or trade with; while
 * the factories answer, only a loading line shows.
 */
const FactoryVaultGate: React.FC<{ vault: Address; children: React.ReactNode }> = ({ vault, children }) => {
  const t = useTranslations('FactoryCheck');
  const { check } = useFactoryVaultGate(vault);

  if (check === 'vault') return <>{children}</>;
  if (check === 'loading') return <p className={styles.note}>{t('loading')}</p>;
  return (
    <section
      className={styles.box}
      role="alert"
    >
      <strong>{check === 'failed' ? t('failed.title') : t('notVault.title')}</strong>
      <p className={styles.text}>{check === 'failed' ? t('failed.text') : t('notVault.text')}</p>
      <code className={styles.address}>{vault}</code>
      <Link href="/">{t('home')}</Link>
    </section>
  );
};

export default FactoryVaultGate;
