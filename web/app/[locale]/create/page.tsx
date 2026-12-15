import React from 'react';
import { getTranslations, setRequestLocale } from 'next-intl/server';

import CreateVaultForm from '@/components/CreateVaultForm/CreateVaultForm';
import shared from '@/styles/shared.module.scss';

import styles from '../page.module.scss';
import local from './page.module.scss';

export default async function CreatePage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  const t = await getTranslations('CreateVault');

  return (
    <div className={styles.page}>
      <div className={local.intro}>
        <h1 className={local.title}>{t('title')}</h1>
        <p className={shared.muted}>{t('subtitle')}</p>
      </div>
      <CreateVaultForm />
    </div>
  );
}
