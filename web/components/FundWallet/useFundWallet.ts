'use client';

import { useRef, type MouseEvent } from 'react';

import { useHyperEvmBalances } from '@/lib/hooks/useHyperEvmBalances';

/** The funding dialog and the wallet's HyperEVM balances it shows. */
export function useFundWallet() {
  const dialog = useRef<HTMLDialogElement>(null);
  const { address, usdc, hype } = useHyperEvmBalances();
  return {
    dialog,
    address,
    usdc,
    hype,
    open: () => dialog.current?.showModal(),
    close: () => dialog.current?.close(),
    // A click on the backdrop (the dialog element itself, outside the panel) closes it.
    backdropClick: (event: MouseEvent<HTMLDialogElement>) => {
      if (event.target === dialog.current) dialog.current?.close();
    },
  };
}
