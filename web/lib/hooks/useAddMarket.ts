'use client';

import type { Address } from 'viem';

import type { MarketAddition } from '@/lib/terminal/markets';

import { useVaultActions } from './useVaultActions';

/** What the market picker needs to add an inactive market: the write, whether one is going through, its error. */
export type MarketAdder = {
  /** Adds the dex or tracks the token; true once the transaction went through and the lists were re-read. */
  add: (addition: MarketAddition) => Promise<boolean>;
  pending: boolean;
  error: string | null;
};

/**
 * API vault, leader: puts a platform-allowed HIP-3 dex or spot token into the vault's NAV (addPerpDex / trackSpot), so
 * its markets can be traded. `onAdded` re-reads the vault's lists once the transaction confirmed: the picker's rows
 * turn active from that read, without a reload. Its own useVaultActions, so the error shown is this write's and not
 * another one's.
 */
export function useAddMarket(vault: Address, onAdded: () => Promise<unknown>): MarketAdder {
  const actions = useVaultActions(vault);
  return {
    add: async (addition) => {
      const ok =
        addition.kind === 'dex'
          ? await actions.addPerpDex(addition.dex)
          : await actions.trackSpot(addition.token, addition.spotIndex);
      if (ok) await onAdded();
      return Boolean(ok);
    },
    pending: actions.pending,
    error: actions.error,
  };
}
