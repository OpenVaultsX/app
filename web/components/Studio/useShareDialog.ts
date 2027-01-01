'use client';

import { useRef, useState } from 'react';
import type { Address } from 'viem';

import { DEFAULT_CARD, type CardOptions } from '@/lib/share/card';
import { hasMonth } from '@/lib/vaults/discover';
import type { VaultStats } from '@/lib/vaults/stats';

/** The share dialog: whether it is open, the card's options, and the showcase link to copy. */
export function useShareDialog(vault: Address, stat: VaultStats | undefined) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [options, setOptions] = useState<CardOptions>(DEFAULT_CARD);
  const [copied, setCopied] = useState(false);
  return {
    dialog,
    open,
    options,
    copied,
    // Under 30 days the card says "New": there is no figure to choose, and no drawdown to show.
    measured: stat !== undefined && hasMonth(stat),
    setMetric: (metric: CardOptions['metric']) => setOptions((now) => ({ ...now, metric })),
    setShown: (key: 'drawdown' | 'stake', shown: boolean) => setOptions((now) => ({ ...now, [key]: shown })),
    show: () => {
      setOpen(true);
      dialog.current?.showModal();
    },
    close: () => dialog.current?.close(),
    closed: () => setOpen(false),
    copyShowcase: () => {
      const root = `${window.location.origin}${window.location.pathname.split('/vault/')[0]}`;
      void navigator.clipboard?.writeText(`${root}/vault/${vault}/welcome`).then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      });
    },
  };
}
