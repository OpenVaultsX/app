'use client';

import { useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { Address } from 'viem';

import { getInfoClient, getSubscriptionClient } from '@/lib/hyperliquid/clients';
import { useVaultLists } from '@/lib/hooks/useVaultLists';
import type { CoreAccountView } from '@/lib/types/core';
import { accountKeys, ordersView, patchDex, perpsPart, readAccount, spotView } from '@/lib/vaults/sources/account';

/**
 * The HyperCore account of an address: perp positions and margin on the main dex and on every HIP-3 dex the vault
 * tracks in its NAV (OpenVault.lists(); `live` accounts, Hyperliquid's own vaults, trade the main dex only: knowledge
 * V3), spot balances and open orders. One cache entry per address and dex set (sources/account `accountKeys.core`),
 * shared by every component.
 */
export function useCoreAccount(account: Address | undefined, live = false) {
  const queryClient = useQueryClient();
  const lists = useVaultLists(live ? undefined : account);
  const dexes = lists.dexNames;
  const dexKey = dexes.join(',');
  const queryKey = accountKeys.core(account, dexes);

  // Hyperliquid: one snapshot, then the account's WebSocket streams (positions and margin and open orders per dex,
  // spot balances) write straight into the cached view, so the terminal moves when Hyperliquid's own app does.
  useEffect(() => {
    if (!account) return;
    const names = dexKey ? dexKey.split(',') : [];
    const key = accountKeys.core(account, names);
    const update = (change: (view: CoreAccountView) => CoreAccountView) =>
      queryClient.setQueryData<CoreAccountView>(key, (current) => (current ? change(current) : current));
    const subs = getSubscriptionClient();
    let cancelled = false;
    const stops: (() => Promise<void>)[] = [];
    const keep = (sub: Promise<{ unsubscribe: () => Promise<void> }>) =>
      sub
        .then((s) => (cancelled ? void s.unsubscribe() : void stops.push(() => s.unsubscribe())))
        .catch(() => undefined);
    for (const dex of [null, ...names]) {
      const params = dex === null ? { user: account } : { user: account, dex };
      keep(
        subs.clearinghouseState(params, (event) =>
          update((view) => patchDex(view, dex, perpsPart(event.clearinghouseState, dex))),
        ),
      );
      keep(
        subs.openOrders(params, (event) =>
          update((view) => patchDex(view, dex, { openOrders: ordersView(event.orders) })),
        ),
      );
    }
    keep(
      subs.spotState({ user: account }, (event) => update((view) => ({ ...view, spot: spotView(event.spotState) }))),
    );
    return () => {
      cancelled = true;
      stops.forEach((stop) => void stop());
    };
  }, [account, queryClient, dexKey]);

  return useQuery({
    queryKey,
    enabled: Boolean(account) && lists.ready,
    // The streams do the work; this is only a safety net.
    refetchInterval: 30_000,
    queryFn: () => readAccount(getInfoClient(), account as Address, dexes),
  });
}
