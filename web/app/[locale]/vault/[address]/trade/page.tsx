import React from 'react';
import { notFound } from 'next/navigation';
import { setRequestLocale } from 'next-intl/server';
import { isAddress } from 'viem';

import TradeTerminal from '@/components/TradeTerminal/TradeTerminal';

type Props = { params: Promise<{ locale: string; address: string }> };

export default async function TradePage({ params }: Props) {
  const { locale, address } = await params;
  setRequestLocale(locale);
  if (!isAddress(address)) notFound();

  return <TradeTerminal vault={address} />;
}
