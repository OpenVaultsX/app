import React from 'react';
import { getTranslations, setRequestLocale } from 'next-intl/server';

import AppShell from '@/components/AppShell/AppShell';
import Referrals from '@/components/Referrals/Referrals';

export default async function ReferralsPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  const t = await getTranslations('App');

  return (
    <AppShell title={t('nav.referrals')}>
      <Referrals />
    </AppShell>
  );
}
