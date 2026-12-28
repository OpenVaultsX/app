import React from 'react';
import { getTranslations, setRequestLocale } from 'next-intl/server';

import AdminPanel from '@/components/AdminPanel/AdminPanel';
import AppShell from '@/components/AppShell/AppShell';

export default async function AdminPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  const t = await getTranslations('Admin');

  return (
    <AppShell title={t('title')}>
      <AdminPanel />
    </AppShell>
  );
}
