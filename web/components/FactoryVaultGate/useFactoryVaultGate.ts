'use client';

import type { Address } from 'viem';

import { useSyncReport } from '@/components/SyncStatus/useSyncStatus';
import { useFactoryVault } from '@/lib/hooks/useFactoryVault';
import { settled } from '@/lib/sync/status';

/** Whether one of this site's factories created the vault, reported to the shell's sync bar. */
export function useFactoryVaultGate(vault: Address) {
  const { check } = useFactoryVault(vault);
  // The factory's answer is the page's first HyperEVM read: the shell's sync bar counts it.
  useSyncReport({
    hyperevm: settled(check === 'vault' || check === 'notVault', {
      fetching: check === 'loading',
      failed: check === 'failed',
    }),
  });
  return { check };
}
