import React from 'react';
import { getTranslations, setRequestLocale } from 'next-intl/server';

import AdminPanel from '@/components/AdminPanel/AdminPanel';
import shared from '@/styles/shared.module.scss';

export default async function AdminPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  const t = await getTranslations('Admin');

  return (
    <div>
      <h1 className={shared.pageTitle}>{t('title')}</h1>
      <AdminPanel />
    </div>
  );
}
