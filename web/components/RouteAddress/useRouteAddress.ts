'use client';

import { useEffect } from 'react';
import { useSearchParams } from 'next/navigation';
import { isAddress, zeroAddress, type Address } from 'viem';
import { useReadContract } from 'wagmi';

import { isStudioTab, resolveStudioTab, studioHref } from '@/components/Studio/tabs';
import { useRouter } from '@/i18n/routing';
import { OpenVault } from '@/lib/contracts';
import { useHydrated } from '@/lib/hooks/useHydrated';
import { useVaultContract } from '@/lib/hooks/useVaultContract';
import { sameAddress } from '@/lib/utils/address';
import { shortAddress } from '@/lib/utils/format';
import { ADDRESS_PLACEHOLDER } from '@/lib/vaults/routeAddress';

/** The address a page shows: from its path, or on the static site's prebuilt page from `?a=`. */
export function useRouteAddress(param: string): Address | null {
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
export function useVaultName(vault: Address): string {
  const name = useReadContract({ address: vault, abi: OpenVault.name, functionName: 'name' });
  // Hydrating, the server's text: the address (the name may already be in the query cache by then).
  const hydrated = useHydrated();
  return (hydrated && name.data) || shortAddress(vault);
}

/** The studio's vault and section; a section the studio no longer has is redirected to where its content lives. */
export function useStudioRoute(address: string) {
  const router = useRouter();
  const vault = useRouteAddress(address);
  const raw = useSearchParams().get('tab');
  const tab = resolveStudioTab(raw);
  const legacy = Boolean(vault && raw && !isStudioTab(raw));
  useEffect(() => {
    if (legacy && vault) router.replace(studioHref(vault, tab));
  }, [legacy, vault, tab, router]);
  return { vault, tab };
}

/** The terminal's vault and whose terminal it is: the leader's, someone else's, or not known yet (null). */
export function useTradeRoute(address: string) {
  const vault = useRouteAddress(address);
  const { details, user } = useVaultContract(vault ?? zeroAddress);
  // Before hydration the wallet is unknown: no notice rather than "view only" for the leader.
  const hydrated = useHydrated();
  const role = hydrated && details ? { name: details.name, leader: sameAddress(user, details.state.leader) } : null;
  return { vault, role };
}

/** The showcase's vault, and whether the page may render (it is browser-only itself). */
export function useShowcaseRoute(address: string) {
  const vault = useRouteAddress(address);
  // No app shell here to hold the page back until hydrated (see useHydrated): the page is browser-only itself.
  const hydrated = useHydrated();
  return { vault, hydrated };
}
