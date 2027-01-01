'use client';

import React from 'react';
import { useTranslations } from 'next-intl';
import type { Address } from 'viem';

import NotFound from '@/app/[locale]/not-found';
import FactoryVaultGate from '@/components/FactoryVaultGate/FactoryVaultGate';
import HyperliquidVaultView from '@/components/HyperliquidVaultView/HyperliquidVaultView';
import TradeTerminal from '@/components/TradeTerminal/TradeTerminal';
import VaultCreated from '@/components/VaultCreated/VaultCreated';
import VaultShowcase from '@/components/VaultShowcase/VaultShowcase';
import AppShell from '@/components/AppShell/AppShell';
import Factsheet from '@/components/Factsheet/Factsheet';
import Studio from '@/components/Studio/Studio';
import { Link } from '@/i18n/routing';

import { useRouteAddress, useShowcaseRoute, useStudioRoute, useTradeRoute, useVaultName } from './useRouteAddress';

/** The vault's name for the top bar (its address until read). */
function VaultName({ vault }: { vault: Address }) {
  return <>{useVaultName(vault)}</>;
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
  const { vault, tab } = useStudioRoute(address);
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
  const { vault, role } = useTradeRoute(address);
  if (!vault) return <NotFound />;
  const notice = role
    ? role.leader
      ? { text: tt('tradingForVault', { name: role.name }) }
      : {
          text: tt('viewOnly', { name: role.name }),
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
  const { vault, hydrated } = useShowcaseRoute(address);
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
