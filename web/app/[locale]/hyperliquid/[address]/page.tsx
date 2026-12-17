import React, { Suspense } from 'react';
import { notFound } from 'next/navigation';
import { setRequestLocale } from 'next-intl/server';
import { isAddress } from 'viem';

import { HyperliquidRoute } from '@/components/RouteAddress/RouteAddress';
import { ADDRESS_PLACEHOLDER } from '@/lib/vaults/routeAddress';

type Props = { params: Promise<{ locale: string; address: string }> };

/** Prebuilt once for the static site, which fills in the address from the URL (RouteAddress). */
export function generateStaticParams() {
  return [{ address: ADDRESS_PLACEHOLDER }];
}

export default async function Page({ params }: Props) {
  const { locale, address } = await params;
  setRequestLocale(locale);
  if (address !== ADDRESS_PLACEHOLDER && !isAddress(address)) notFound();

  return (
    <Suspense fallback={null}>
      <HyperliquidRoute address={address} />
    </Suspense>
  );
}
