import React from 'react';
import { getTranslations, setRequestLocale } from 'next-intl/server';

import AppShell from '@/components/AppShell/AppShell';
import TestCases from '@/components/TestCases/TestCases';

export default async function TestCasesPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  const t = await getTranslations('App');

  return (
    <AppShell title={t('nav.testCases')}>
      <TestCases />
    </AppShell>
  );
}
