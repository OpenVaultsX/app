import React from 'react';
import { setRequestLocale } from 'next-intl/server';

import { productFonts } from '@/app/fonts';
import Landing from '@/components/Landing/Landing';

export default async function HomePage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);

  return <Landing fontClassName={productFonts} />;
}
