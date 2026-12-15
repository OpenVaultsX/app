import React from 'react';
import { setRequestLocale } from 'next-intl/server';

import DepositsPanel from '@/components/DepositsPanel/DepositsPanel';
import VaultList from '@/components/VaultList/VaultList';

import styles from './page.module.scss';

export default async function AppPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);

  return (
    <div className={styles.page}>
      <VaultList />
      <DepositsPanel />
    </div>
  );
}
