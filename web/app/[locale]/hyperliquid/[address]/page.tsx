import React from 'react';
import { notFound } from 'next/navigation';
import { setRequestLocale } from 'next-intl/server';
import { isAddress } from 'viem';

import HyperliquidVaultView from '@/components/HyperliquidVaultView/HyperliquidVaultView';

type Props = { params: Promise<{ locale: string; address: string }> };

export default async function HyperliquidVaultPage({ params }: Props) {
  const { locale, address } = await params;
  setRequestLocale(locale);
  if (!isAddress(address)) notFound();

  return <HyperliquidVaultView vault={address} />;
}
