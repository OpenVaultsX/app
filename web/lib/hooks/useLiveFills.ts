'use client';

import { useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { Address } from 'viem';

import { getInfoClient, getSubscriptionClient } from '@/lib/hyperliquid/clients';

/** A fill as the tables show it (lib/data/model.ts: the same shape from either source). */
export type Fill = import('@/lib/data/model').Fill;

type HlFill = Awaited<ReturnType<ReturnType<typeof getInfoClient>['userFills']>>[number];
const toFill = (f: HlFill): Fill => ({
  time: f.time,
  coin: f.coin,
  side: f.side,
  px: Number(f.px),
  sz: Number(f.sz),
  dir: f.liquidation ? `Liquidation: ${f.dir}` : f.dir,
  fee: Number(f.fee),
  closedPnl: Number(f.closedPnl),
  liquidation: Boolean(f.liquidation),
  hash: f.hash,
});

const MAX_FILLS = 100;

/** The vault account's latest trades, newest first, live: Hyperliquid's userFills, then its WebSocket stream (the
 *  terminal). The paged fills of a vault page are lib/data's `useFills`. */
export function useLiveFills(vault: Address) {
  const queryClient = useQueryClient();

  // Hyperliquid: new fills arrive on the account's WebSocket stream and go on top of the list at once.
  useEffect(() => {
    let cancelled = false;
    let stop: (() => Promise<void>) | undefined;
    getSubscriptionClient()
      .userFills({ user: vault }, (event) => {
        if (event.isSnapshot) return;
        queryClient.setQueriesData<Fill[]>({ queryKey: fillsQueryOptions(vault).queryKey }, (current) =>
          [...event.fills.map(toFill), ...(current ?? [])].slice(0, MAX_FILLS),
        );
      })
      .then((sub) => (cancelled ? void sub.unsubscribe() : (stop = () => sub.unsubscribe())))
      .catch(() => undefined);
    return () => {
      cancelled = true;
      void stop?.();
    };
  }, [vault, queryClient]);

  return useQuery({ ...fillsQueryOptions(vault), refetchInterval: 60_000 });
}

/** The fills' cache entry, shared with the direct data source (lib/data). */
export const fillsQueryOptions = (vault: Address) => ({
  queryKey: ['fills', vault] as const,
  staleTime: 15_000,
  queryFn: async (): Promise<Fill[]> =>
    (await getInfoClient().userFills({ user: vault })).slice(0, MAX_FILLS).map(toFill),
});
