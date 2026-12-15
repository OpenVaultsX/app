'use client';

import { useMemo } from 'react';
import type { Address } from 'viem';

import { useCoreAccount } from './useCoreAccount';
import { useMarkets } from './useMarkets';
import { useOpenMarkets } from './useOpenMarkets';

/**
 * What the emergency stop needs from the Hyperliquid API, which the contract cannot read on its own: the vault's open
 * perp markets (sorted; a strict vault closes its own anyway) and its resting orders, which the stopping transaction
 * cancels before it closes every position.
 */
export function useStopArgs(vault: Address): {
  markets: readonly number[];
  cancels: readonly { asset: number; oid: bigint }[];
} {
  const account = useCoreAccount(vault);
  const markets = useMarkets();
  const openMarkets = useOpenMarkets(vault);
  return useMemo(
    () => ({
      markets: openMarkets,
      cancels: (account.data?.openOrders ?? []).flatMap((order) => {
        const market = markets.data?.find((m) => m.coin === order.coin);
        return market ? [{ asset: market.asset, oid: BigInt(order.oid) }] : [];
      }),
    }),
    [account.data, markets.data, openMarkets],
  );
}
