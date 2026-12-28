import React from 'react';
import type { Metadata } from 'next';
import { getTranslations, setRequestLocale } from 'next-intl/server';

import AppShell from '@/components/AppShell/AppShell';
import LegalPage from '@/components/Legal/LegalPage';

type Params = { params: Promise<{ locale: string }> };

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { locale } = await params;
  const tl = await getTranslations({ locale, namespace: 'Legal' });
  return { title: tl('risks.metaTitle'), description: tl('risks.lead') };
}

export default async function RisksPage({ params }: Params) {
  const { locale } = await params;
  setRequestLocale(locale);
  const t = await getTranslations('App');
  return (
    <AppShell
      title={t('risks')}
      prerendered
    >
      <LegalPage page="risks" />
    </AppShell>
  );
}
