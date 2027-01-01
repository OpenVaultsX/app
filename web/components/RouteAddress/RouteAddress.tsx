'use client';

import React, { useEffect } from 'react';
import { useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { isAddress, zeroAddress, type Address } from 'viem';
import { useReadContract } from 'wagmi';

import NotFound from '@/app/[locale]/not-found';
import FactoryVaultGate from '@/components/FactoryVaultGate/FactoryVaultGate';
import HyperliquidVaultView from '@/components/HyperliquidVaultView/HyperliquidVaultView';
import TradeTerminal from '@/components/TradeTerminal/TradeTerminal';
import VaultCreated from '@/components/VaultCreated/VaultCreated';
import VaultShowcase from '@/components/VaultShowcase/VaultShowcase';
import AppShell from '@/components/AppShell/AppShell';
import Factsheet from '@/components/Factsheet/Factsheet';
import Studio from '@/components/Studio/Studio';
import { isStudioTab, resolveStudioTab, studioHref } from '@/components/Studio/tabs';
import { Link, useRouter } from '@/i18n/routing';
import { OpenVault } from '@/lib/contracts';
import { useHydrated } from '@/lib/hooks/useHydrated';
import { useVaultContract } from '@/lib/hooks/useVaultContract';
import { sameAddress } from '@/lib/utils/address';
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
  const name = useReadContract({ address: vault, abi: OpenVault.name, functionName: 'name' });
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

/**
 * The leader studio of one vault, in the app shell under Your vaults; the section comes from `?tab=`. The vault's
 * name in the top bar links to its public page. A section the studio no longer has (`share`, `depositors`) is
 * redirected to where its content lives.
 */
export function StudioRoute({ address }: { address: string }) {
  const t = useTranslations('App');
  const router = useRouter();
  const vault = useRouteAddress(address);
  const raw = useSearchParams().get('tab');
  const tab = resolveStudioTab(raw);
  const legacy = Boolean(vault && raw && !isStudioTab(raw));
  useEffect(() => {
    if (legacy && vault) router.replace(studioHref(vault, tab));
  }, [legacy, vault, tab, router]);
  if (!vault) return <NotFound />;
  return (
    <AppShell
      title={t(`studio.${tab}`)}
      parent={{ label: t('yourVaults') }}
      middle={
        <Link href={`/vault/${vault}`}>
          <VaultName vault={vault} />
        </Link>
      }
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

/**
 * A vault's terminal, in the app shell like every other page; the terminal itself fills the surface. The shell's
 * notice bar says whose terminal it is: the leader trades for the vault, anyone else only looks (and gets the way
 * back to the vault).
 */
export function TradeRoute({ address }: { address: string }) {
  const t = useTranslations('App');
  const tt = useTranslations('Terminal');
  const vault = useRouteAddress(address);
  const { details, user } = useVaultContract(vault ?? zeroAddress);
  // Before hydration the wallet is unknown: no notice rather than "view only" for the leader.
  const hydrated = useHydrated();
  if (!vault) return <NotFound />;
  const notice =
    hydrated && details
      ? sameAddress(user, details.state.leader)
        ? { text: tt('tradingForVault', { name: details.name }) }
        : {
            text: tt('viewOnly', { name: details.name }),
            action: { label: tt('backToVault'), href: `/vault/${vault}` },
          }
      : null;
  return (
    <AppShell
      title={t('terminal')}
      parent={{ label: t('nav.discover'), href: '/app' }}
      middle={
        <Link href={`/vault/${vault}`}>
          <VaultName vault={vault} />
        </Link>
      }
      notice={notice}
      wide
    >
      <FactoryVaultGate vault={vault}>
        <TradeTerminal vault={vault} />
      </FactoryVaultGate>
    </AppShell>
  );
}

/** Where creating a vault ends, in the app shell under Your vaults (VaultCreated). */
export function CreatedRoute({ address }: { address: string }) {
  const t = useTranslations('App');
  const vault = useRouteAddress(address);
  if (!vault) return <NotFound />;
  return (
    <AppShell
      title={<VaultName vault={vault} />}
      parent={{ label: t('yourVaults') }}
    >
      <FactoryVaultGate vault={vault}>
        <VaultCreated vault={vault} />
      </FactoryVaultGate>
    </AppShell>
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
