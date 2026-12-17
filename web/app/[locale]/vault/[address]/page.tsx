import React from 'react';
import { notFound } from 'next/navigation';
import { setRequestLocale } from 'next-intl/server';
import { isAddress } from 'viem';

import FactoryVaultGate from '@/components/FactoryVaultGate/FactoryVaultGate';
import VaultView from '@/components/VaultView/VaultView';

type Props = { params: Promise<{ locale: string; address: string }> };

export default async function VaultPage({ params }: Props) {
  const { locale, address } = await params;
  setRequestLocale(locale);
  if (!isAddress(address)) notFound();

  // Only vaults this site's factory created: a link can point at a look-alike contract.
  return (
    <FactoryVaultGate vault={address}>
      <VaultView vault={address} />
    </FactoryVaultGate>
  );
}
