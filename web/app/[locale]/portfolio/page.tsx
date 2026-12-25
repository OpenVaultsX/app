import React from 'react';
import { getTranslations, setRequestLocale } from 'next-intl/server';

import AppShell from '@/components/AppShell/AppShell';
import Portfolio from '@/components/Portfolio/Portfolio';

export default async function PortfolioPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  const t = await getTranslations('App');

  return (
    <AppShell title={t('nav.portfolio')}>
      <Portfolio />
    </AppShell>
  );
}
