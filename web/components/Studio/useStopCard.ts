'use client';

import { useRef, useState, type FormEvent } from 'react';
import type { Address } from 'viem';

import { useStopArgs } from '@/lib/hooks/useStopArgs';
import { useVaultActions } from '@/lib/hooks/useVaultActions';

/** The stop behind typing the vault's name: the dialog, what was typed, and the stop itself. */
export function useStopCard(vault: Address, name: string) {
  const actions = useVaultActions(vault);
  const stop = useStopArgs(vault);
  const dialog = useRef<HTMLDialogElement>(null);
  const [typed, setTyped] = useState('');
  const matches = typed.trim() === name.trim();

  return {
    dialog,
    typed,
    setTyped,
    matches,
    pending: actions.pending,
    error: actions.error,
    open: () => {
      setTyped('');
      dialog.current?.showModal();
    },
    close: () => dialog.current?.close(),
    submit: async (event: FormEvent) => {
      event.preventDefault();
      if (!matches) return;
      const done = await actions.triggerEmergency(0n, stop);
      if (done) dialog.current?.close();
    },
  };
}
