'use client';

import React, { useEffect } from 'react';
import { useSearchParams } from 'next/navigation';
import { isAddress, type Address } from 'viem';

import NotFound from '@/app/[locale]/not-found';
import FactoryVaultGate from '@/components/FactoryVaultGate/FactoryVaultGate';
import HyperliquidVaultView from '@/components/HyperliquidVaultView/HyperliquidVaultView';
import TradeTerminal from '@/components/TradeTerminal/TradeTerminal';
import VaultShowcase from '@/components/VaultShowcase/VaultShowcase';
import VaultView from '@/components/VaultView/VaultView';
import { ADDRESS_PLACEHOLDER } from '@/lib/vaults/routeAddress';

/** The address a page shows: from its path, or on the static site's prebuilt page from `?a=`. */
function useRouteAddress(param: string): Address | null {
  const search = useSearchParams();
  const raw = param === ADDRESS_PLACEHOLDER ? (search.get('a') ?? '') : param;
  const valid = isAddress(raw);
  useEffect(() => {
    if (param !== ADDRESS_PLACEHOLDER || !valid) return;
    const path = window.location.pathname.replace(`/${ADDRESS_PLACEHOLDER}/`, `/${raw}/`);
    // The hash stays: #deposit and #edit open a part of the page.
    window.history.replaceState(window.history.state, '', path + window.location.hash);
  }, [param, raw, valid]);
  return valid ? raw : null;
}

/** A vault of this site's factory: a link can point at a look-alike contract. */
export function VaultRoute({ address }: { address: string }) {
  const vault = useRouteAddress(address);
  if (!vault) return <NotFound />;
  return (
    <FactoryVaultGate vault={vault}>
      <VaultView vault={vault} />
    </FactoryVaultGate>
  );
}

export function TradeRoute({ address }: { address: string }) {
  const vault = useRouteAddress(address);
  if (!vault) return <NotFound />;
  return (
    <FactoryVaultGate vault={vault}>
      <TradeTerminal vault={vault} />
    </FactoryVaultGate>
  );
}

/** A vault's showcase: only for the factory's vaults, so a look-alike contract gets no welcome page. */
export function ShowcaseRoute({ address }: { address: string }) {
  const vault = useRouteAddress(address);
  if (!vault) return <NotFound />;
  return (
    <FactoryVaultGate vault={vault}>
      <VaultShowcase vault={vault} />
    </FactoryVaultGate>
  );
}

export function HyperliquidRoute({ address }: { address: string }) {
  const vault = useRouteAddress(address);
  if (!vault) return <NotFound />;
  return <HyperliquidVaultView vault={vault} />;
}
