import React from 'react';
import { getTranslations, setRequestLocale } from 'next-intl/server';

import AppShell from '@/components/AppShell/AppShell';
import CreateVaultForm from '@/components/CreateVaultForm/CreateVaultForm';

export default async function CreatePage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  const t = await getTranslations('App');

  return (
    <AppShell title={t('nav.create')}>
      <CreateVaultForm />
    </AppShell>
  );
}
