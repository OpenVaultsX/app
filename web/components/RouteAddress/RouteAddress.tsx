'use client';

import React, { useEffect } from 'react';
import { useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { isAddress, type Address } from 'viem';
import { useReadContract } from 'wagmi';

import NotFound from '@/app/[locale]/not-found';
import FactoryVaultGate from '@/components/FactoryVaultGate/FactoryVaultGate';
import HyperliquidVaultView from '@/components/HyperliquidVaultView/HyperliquidVaultView';
import TradeTerminal from '@/components/TradeTerminal/TradeTerminal';
import VaultShowcase from '@/components/VaultShowcase/VaultShowcase';
import AppShell from '@/components/AppShell/AppShell';
import Factsheet from '@/components/Factsheet/Factsheet';
import Studio from '@/components/Studio/Studio';
import { isStudioTab, type StudioTab } from '@/components/Studio/tabs';
import { openVaultAbi } from '@/lib/contracts';
import { useHydrated } from '@/lib/hooks/useHydrated';
import { shortAddress } from '@/lib/utils/format';
import { ADDRESS_PLACEHOLDER } from '@/lib/vaults/routeAddress';

/** The address a page shows: from its path, or on the static site's prebuilt page from `?a=`. */
function useRouteAddress(param: string): Address | null {
  const search = useSearchParams();
  const raw = param === ADDRESS_PLACEHOLDER ? (search.get('a') ?? '') : param;
  const valid = isAddress(raw);
  useEffect(() => {
    if (param !== ADDRESS_PLACEHOLDER || !valid) return;
    const path = window.location.pathname.replace(`/${ADDRESS_PLACEHOLDER}/`, `/${raw}/`);
    // The rest of the query (a studio's ?tab=) and the hash (#deposit, #edit open a part of the page) stay.
    const rest = new URLSearchParams(window.location.search);
    rest.delete('a');
    const query = rest.toString();
    window.history.replaceState(window.history.state, '', path + (query ? `?${query}` : '') + window.location.hash);
  }, [param, raw, valid]);
  return valid ? raw : null;
}

/** The vault's name for the top bar (its address until read). */
function VaultName({ vault }: { vault: Address }) {
  const name = useReadContract({ address: vault, abi: openVaultAbi, functionName: 'name' });
  // Hydrating, the server's text: the address (the name may already be in the query cache by then).
  const hydrated = useHydrated();
  return <>{(hydrated && name.data) || shortAddress(vault)}</>;
}

/** A vault of this site's factory, in the app shell under Discover: a link can point at a look-alike contract. */
export function VaultRoute({ address }: { address: string }) {
  const t = useTranslations('App');
  const vault = useRouteAddress(address);
  if (!vault) return <NotFound />;
  return (
    <AppShell
      title={<VaultName vault={vault} />}
      parent={{ label: t('nav.discover'), href: '/app' }}
    >
      <FactoryVaultGate vault={vault}>
        <Factsheet vault={vault} />
      </FactoryVaultGate>
    </AppShell>
  );
}

/** The leader studio of one vault, in the app shell under Your vaults; the section comes from `?tab=`. */
export function StudioRoute({ address }: { address: string }) {
  const t = useTranslations('App');
  const vault = useRouteAddress(address);
  const raw = useSearchParams().get('tab');
  const tab: StudioTab = isStudioTab(raw) ? raw : 'overview';
  if (!vault) return <NotFound />;
  return (
    <AppShell
      title={t(`studio.${tab}`)}
      parent={{ label: t('yourVaults') }}
      middle={<VaultName vault={vault} />}
    >
      <FactoryVaultGate vault={vault}>
        <Studio
          vault={vault}
          tab={tab}
        />
      </FactoryVaultGate>
    </AppShell>
  );
}

export function TradeRoute({ address }: { address: string }) {
  const vault = useRouteAddress(address);
  // No app shell here to hold the page back until hydrated (see useHydrated): the page is browser-only itself.
  const hydrated = useHydrated();
  if (!vault) return <NotFound />;
  if (!hydrated) return null;
  return (
    <FactoryVaultGate vault={vault}>
      <TradeTerminal vault={vault} />
    </FactoryVaultGate>
  );
}

/** A vault's showcase: only for the factory's vaults, so a look-alike contract gets no welcome page. */
export function ShowcaseRoute({ address }: { address: string }) {
  const vault = useRouteAddress(address);
  // No app shell here to hold the page back until hydrated (see useHydrated): the page is browser-only itself.
  const hydrated = useHydrated();
  if (!vault) return <NotFound />;
  if (!hydrated) return null;
  return (
    <FactoryVaultGate vault={vault}>
      <VaultShowcase vault={vault} />
    </FactoryVaultGate>
  );
}

export function HyperliquidRoute({ address }: { address: string }) {
  const t = useTranslations('App');
  const vault = useRouteAddress(address);
  if (!vault) return <NotFound />;
  return (
    <AppShell
      title={t('hyperliquidVault')}
      parent={{ label: t('nav.discover'), href: '/app' }}
    >
      <HyperliquidVaultView vault={vault} />
    </AppShell>
  );
}
