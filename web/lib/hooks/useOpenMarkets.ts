'use client';

import { useMemo } from 'react';
import type { Address } from 'viem';

import { useCoreAccount } from './useCoreAccount';
import { useMarkets } from './useMarkets';

/**
 * Asset ids of every perp market where the vault holds a position, in increasing order. Withdrawals pass them to
 * the contract, which cannot list its own positions and checks that the list is complete.
 */
export function useOpenMarkets(vault: Address): readonly number[] {
  const account = useCoreAccount(vault);
  const markets = useMarkets();
  return useMemo(
    () =>
      (account.data?.positions ?? [])
        .map((position) => markets.data?.find((m) => m.kind === 'perp' && m.coin === position.coin)?.asset)
        .filter((asset): asset is number => asset !== undefined)
        .sort((a, b) => a - b),
    [account.data, markets.data],
  );
}
