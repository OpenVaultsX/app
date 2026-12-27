'use client';

import { useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { Address } from 'viem';
import { useConfig } from 'wagmi';
import { readContract } from 'wagmi/actions';

import { deployment, isLocal } from '@/lib/config/network';
import { localCoreAbi } from '@/lib/contracts';
import { localAccountView } from '@/lib/hyperliquid/localAccount';
import { getInfoClient, getSubscriptionClient } from '@/lib/hyperliquid/clients';
import { useVaultLists } from '@/lib/hooks/useVaultLists';
import type { CoreAccountView } from '@/lib/types/core';
import { accountKeys, ordersView, patchDex, perpsPart, readAccount, spotView } from '@/lib/vaults/sources/account';

/**
 * The HyperCore account of an address: perp positions and margin on the main dex and on every HIP-3 dex the vault
 * tracks in its NAV (OpenVault.lists(); `live` accounts, Hyperliquid's own vaults, trade the main dex only: knowledge
 * V3), spot balances and open orders. `live` reads Hyperliquid even on the devnet (native Hyperliquid vaults exist only
 * there). One cache entry per address and dex set (sources/account `accountKeys.core`), shared by every component.
 */
export function useCoreAccount(account: Address | undefined, live = false) {
  const config = useConfig();
  const queryClient = useQueryClient();
  const local = isLocal && !live;
  const lists = useVaultLists(live || local ? undefined : account);
  const dexes = lists.dexNames;
  const dexKey = dexes.join(',');
  const queryKey = accountKeys.core(account, local, dexes);

  // Hyperliquid: one snapshot, then the account's WebSocket streams (positions and margin and open orders per dex,
  // spot balances) write straight into the cached view, so the terminal moves when Hyperliquid's own app does.
  useEffect(() => {
    if (local || !account) return;
    const names = dexKey ? dexKey.split(',') : [];
    const key = accountKeys.core(account, false, names);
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
  }, [account, local, queryClient, dexKey]);

  return useQuery({
    queryKey,
    enabled: Boolean(account) && lists.ready,
    // The devnet has no streams: read the simulator every second. On Hyperliquid the streams do the work and this
    // is only a safety net.
    refetchInterval: local ? 1_000 : 30_000,
    queryFn: () =>
      local ? readLocal(config, account as Address) : readAccount(getInfoClient(), account as Address, dexes),
  });
}

/** Devnet: the simulated HyperCore (LocalCore) answers the same questions on-chain. Amounts are 6-decimal USD. */
async function readLocal(config: ReturnType<typeof useConfig>, user: Address): Promise<CoreAccountView> {
  const core = deployment?.localCore;
  if (!core) throw new Error('LocalCore is not deployed');
  const [view, orders] = await Promise.all([
    readContract(config, { address: core, abi: localCoreAbi, functionName: 'account', args: [user] }),
    readContract(config, { address: core, abi: localCoreAbi, functionName: 'openOrdersOf', args: [user] }),
  ]);
  return localAccountView(view, orders);
}
