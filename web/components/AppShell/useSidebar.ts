'use client';

import { useMemo } from 'react';
import { useSearchParams } from 'next/navigation';
import type { Address } from 'viem';
import { useAccount } from 'wagmi';

import { isStudioTab } from '@/components/Studio/tabs';
import { useSyncReport } from '@/components/SyncStatus/useSyncStatus';
import { useSavedVaults } from '@/lib/hooks/useStored';
import { useNow } from '@/lib/hooks/useNow';
import { useVaultContract } from '@/lib/hooks/useVaultContract';
import { useVaultReadiness } from '@/lib/hooks/useVaultReadiness';
import { useVaultStats } from '@/lib/data';
import { useTheme } from '@/lib/theme';
import { sameAddress } from '@/lib/utils/address';
import { holdingsDayChange, holdingsSeries } from '@/lib/math/holdings';
import { ledBy, pickVaults } from '@/lib/vaults/discover';
import type { VaultStats } from '@/lib/vaults/stats';

import { usePagePath, vaultHref } from './appPaths';

const NO_STATS: VaultStats[] = [];

/** On a studio page: which vault it is, lower-cased (the sidebar opens that vault's sections); null elsewhere. */
export const studioVaultOf = (pathname: string) =>
  /^\/vault\/(0x[0-9a-fA-F]{40})\/studio/.exec(pathname)?.[1].toLowerCase() ?? null;

/** The sidebar's figures: the wallet's money, the vaults it leads and the ones it saved. */
export function useSidebar({ hydrated }: { hydrated: boolean }) {
  const { icon } = useTheme();
  const account = useAccount();
  const address = hydrated ? account.address : undefined;
  const pathname = usePagePath();
  const live = useVaultStats();
  // Until hydrated, what the server rendered: no vaults and no figures (the query cache may already hold them).
  const stats = hydrated ? live.stats : NO_STATS;
  // The sidebar reads the list on every page: it reports for the shell's sync bar wherever the page itself does not.
  useSyncReport(live.sync);
  // Rows and the money box wait for the chain's answer (placeholders, not an empty list, until then).
  const chainReady = hydrated && live.sync.hyperevm?.answered !== false;
  const [saved] = useSavedVaults();
  const now = useNow(60_000);

  const led = ledBy(stats, address);
  const savedRows = pickVaults(stats, saved);
  // "Your money": each holding's value now, moved back along its vault's line (the indexer's share price or PnL
  // index), and the change against exactly 24 hours ago (lib/math/holdings).
  const holdings = useMemo(() => stats.filter((v) => (v.mine ?? 0) > 0), [stats]);
  const valued = useMemo(() => holdings.map((v) => ({ usd: v.mine ?? 0, history: v.history })), [holdings]);
  const series = useMemo(() => holdingsSeries(valued, now), [valued, now]);
  const total = holdings.reduce((sum, v) => sum + (v.mine ?? 0), 0);
  const change = useMemo(() => holdingsDayChange(valued, now), [valued, now]);

  return {
    icon,
    address,
    pathname,
    chainReady,
    showMoney: Boolean(address && chainReady && holdings.length),
    total,
    change,
    series,
    led,
    savedRows,
    savedCount: saved.length,
    compareHref: `/compare?v=${savedRows
      .slice(0, 3)
      .map((v) => v.address.toLowerCase())
      .join(',')}`,
    studioVault: studioVaultOf(pathname),
    onVault: (v: VaultStats) => pathname.toLowerCase() === vaultHref(v).toLowerCase(),
  };
}

/** The next setup step of a vault the wallet leads, or null when there is none to show. */
export function useSetupNote(vault: Address) {
  const { details, user } = useVaultContract(vault);
  const readiness = useVaultReadiness(vault, details);
  if (!details || readiness.ready || readiness.loading || details.state.emergency) return null;
  if (!sameAddress(user, details.state.leader) || !readiness.next) return null;
  return readiness.next;
}

/** The studio section open on the page, from its `?tab=`. */
export function useStudioSections() {
  const raw = useSearchParams().get('tab');
  return isStudioTab(raw) ? raw : 'overview';
}
