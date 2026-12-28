'use client';

import { useEffect, useState } from 'react';
import { useAccount } from 'wagmi';

/** How long a wallet may take to reconnect before the page stops waiting for it (ConnectButton gives it the same). */
const PATIENCE_MS = 2_000;

/**
 * Whether the page knows who is looking at it: the wallet has reconnected (or there is none), or it has had its two
 * seconds. Until then nothing that depends on the visitor's role (a leader's strip, a visitor's save button, a setup
 * list) is drawn, so the page never shows one role and then switches to the other.
 */
export function useRoleSettled(): boolean {
  const { status } = useAccount();
  const restoring = status === 'reconnecting' || status === 'connecting';
  const [patient, setPatient] = useState(true);
  useEffect(() => {
    if (!restoring) return setPatient(true);
    const id = setTimeout(() => setPatient(false), PATIENCE_MS);
    return () => clearTimeout(id);
  }, [restoring]);
  return !restoring || !patient;
}
