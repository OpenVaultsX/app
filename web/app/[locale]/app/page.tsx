import React from 'react';
import { getTranslations, setRequestLocale } from 'next-intl/server';

import AppShell from '@/components/AppShell/AppShell';
import Discover from '@/components/Discover/Discover';

export default async function AppPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  const t = await getTranslations('App');

  return (
    <AppShell title={t('nav.discover')}>
      <Discover />
    </AppShell>
  );
}
