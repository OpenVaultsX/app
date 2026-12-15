import React from 'react';
import type { Metadata } from 'next';
import { getTranslations, setRequestLocale } from 'next-intl/server';

import LegalPage from '@/components/Legal/LegalPage';

type Params = { params: Promise<{ locale: string }> };

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'Legal' });
  return { title: t('risks.metaTitle'), description: t('risks.lead') };
}

export default async function RisksPage({ params }: Params) {
  const { locale } = await params;
  setRequestLocale(locale);
  return <LegalPage page="risks" />;
}
