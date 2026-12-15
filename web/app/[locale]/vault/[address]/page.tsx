import React from 'react';
import { notFound } from 'next/navigation';
import { setRequestLocale } from 'next-intl/server';
import { isAddress } from 'viem';

import VaultView from '@/components/VaultView/VaultView';

type Props = { params: Promise<{ locale: string; address: string }> };

export default async function VaultPage({ params }: Props) {
  const { locale, address } = await params;
  setRequestLocale(locale);
  if (!isAddress(address)) notFound();

  return <VaultView vault={address} />;
}
