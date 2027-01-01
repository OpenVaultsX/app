'use client';

import type { Address } from 'viem';

import { useHiddenMarkets, type HiddenMarketState } from '@/lib/hooks/useHiddenMarkets';
import { useVaultActions } from '@/lib/hooks/useVaultActions';
import type { OutsideItem } from '@/lib/vaults/outside';

/** A listed token that `reactivate` can bring back is shown there, not as a token counted at zero. */
export function shownItems(all: OutsideItem[], hidden: Pick<HiddenMarketState, 'label'>[]): OutsideItem[] {
  return all.filter((item) => item.kind !== 'token' || !hidden.some((h) => h.label.startsWith(`${item.where}/`)));
}

/**
 * The outside-funds notice: what the share price leaves out and the hidden markets, with the calls that bring them
 * back. (Not lib/hooks/useOutsideFunds, which finds the items.)
 */
export function useOutsideFundsPanel(vault: Address, all: OutsideItem[]) {
  const actions = useVaultActions(vault);
  const hidden = useHiddenMarkets(vault);
  return {
    items: shownItems(all, hidden),
    hidden,
    pending: actions.pending,
    error: actions.error,
    recover: (call: NonNullable<OutsideItem['recover']>) => actions.recover(call.kind, call.args),
    reactivate: (asset: HiddenMarketState['asset']) => void actions.reactivate(asset),
  };
}
