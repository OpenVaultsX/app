'use client';

import { useAccount } from 'wagmi';

import { studioHref } from '@/components/Studio/tabs';
import { useSyncStatus } from '@/components/SyncStatus/useSyncStatus';
import { useFactoryStatus } from '@/lib/hooks/useFactoryStatus';
import { useHydrated } from '@/lib/hooks/useHydrated';
import { useVaultStats } from '@/lib/hooks/useVaultStats';
import { ledBy } from '@/lib/vaults/discover';

import { usePagePath } from './appPaths';

/** Each notice bar's height (NoticeBar.module.scss), so the terminal can take them off its full-height grid. */
const NOTICE_HEIGHT = 32;

/** Whether the nav entry `href` is the section of the page at `pathname`. */
export function isOnPath(pathname: string, href: string): boolean {
  // The leader's own pages of a vault: the studio, and the one creating a vault ends on.
  const studio = /^\/vault\/[^/]+\/(studio|created)/.test(pathname);
  return href === '/app'
    ? pathname === '/app' ||
        (pathname.startsWith('/vault/') && !studio) ||
        pathname.startsWith('/hyperliquid/') ||
        pathname === '/compare'
    : href === '/create'
      ? pathname === '/create' || studio
      : href === '/docs'
        ? pathname.startsWith('/docs')
        : pathname === href;
}

/** The shell's frame: hydration, the section the page is in, where "Your vaults" leads, the bars' height. */
export function useAppShell({ hasNotice }: { hasNotice: boolean }) {
  const pathname = usePagePath();
  const hydrated = useHydrated();
  const account = useAccount();
  const address = hydrated ? account.address : undefined;
  const { stats } = useVaultStats();
  const sync = useSyncStatus();
  const { creationPaused } = useFactoryStatus();
  // Phones: "Your vaults" opens the studio of the first vault the wallet leads, else the create flow.
  const firstLed = ledBy(stats, address)[0];
  // At most three bars: the sync status first, the maintenance notice while the factory is paused, then the page's
  // own notice.
  const bars = (sync.phase !== 'synced' ? 1 : 0) + (creationPaused ? 1 : 0) + (hasNotice ? 1 : 0);

  return {
    hydrated,
    yourVaultsHref: firstLed ? studioHref(firstLed.address) : '/create',
    isOn: (href: string) => isOnPath(pathname, href),
    noticesHeight: `${bars * NOTICE_HEIGHT}px`,
  };
}
