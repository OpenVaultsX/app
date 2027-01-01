'use client';

import type { Address } from 'viem';

import { vaultHref } from '@/components/AppShell/appPaths';
import { useSyncReport } from '@/components/SyncStatus/useSyncStatus';
import { useOutsideFunds } from '@/lib/hooks/useOutsideFunds';
import { useVaultContract } from '@/lib/hooks/useVaultContract';
import { useVaultHistory } from '@/lib/hooks/useVaultHistory';
import { useVaultReadiness } from '@/lib/hooks/useVaultReadiness';
import { useRoleSettled } from '@/lib/hooks/useRoleSettled';
import { useVaultStats } from '@/lib/data';
import { useOurVaultSync } from '@/lib/hooks/useVaultSync';
import { TradingMode } from '@/lib/types/vault';
import { sameAddress } from '@/lib/utils/address';
import { kindOfMode } from '@/lib/vaults/kinds';

import type { StudioProps } from './Studio';
import type { StudioTab } from './tabs';

/** The studio's reads, and whether the wallet looking is the vault's leader. */
export function useStudio(vault: Address, tab: StudioTab) {
  const { details, user, isLoading, error, sync } = useVaultContract(vault);
  const history = useVaultHistory(vault);
  const { byAddress, sync: listSync } = useVaultStats();
  const stat = byAddress(vault);
  // The shell's sync bar: the vault's reads and the list's (the statistics), its portfolio, and the HyperCore account
  // where a section shows it (Trading; Overview and Settings read the chain only).
  useSyncReport(
    useOurVaultSync(vault, sync, listSync, {
      account: tab === 'trading',
      kind: details ? kindOfMode(details.state.mode) : undefined,
    }),
  );
  const readiness = useVaultReadiness(vault, details ?? null);
  const roleSettled = useRoleSettled();
  const outside = useOutsideFunds(vault, details ?? null);
  const publicHref = vaultHref({ address: vault, mode: 'public' });

  // The wallet's reconnect decides who is looking: nothing role-dependent (the gate, the studio) until it is known.
  if (isLoading || !roleSettled) return { state: 'loading' as const };
  if (error || !details) return { state: 'missing' as const };
  if (!sameAddress(user, details.state.leader))
    return { state: 'notLeader' as const, connected: Boolean(user), publicHref };

  const props: StudioProps = { vault, details, history: history.data, stat };
  return {
    state: 'leader' as const,
    details,
    stat,
    strict: details.state.mode === TradingMode.Strict,
    readiness,
    outside,
    publicHref,
    props,
  };
}
