import React, { Suspense } from 'react';
import { getTranslations, setRequestLocale } from 'next-intl/server';

import AppShell from '@/components/AppShell/AppShell';
import Compare from '@/components/Compare/Compare';

export default async function ComparePage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  const t = await getTranslations('App');

  return (
    <AppShell
      title={t('compare')}
      parent={{ label: t('nav.discover'), href: '/app' }}
    >
      <Suspense fallback={null}>
        <Compare />
      </Suspense>
    </AppShell>
  );
}
