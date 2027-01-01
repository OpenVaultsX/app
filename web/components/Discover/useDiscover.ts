'use client';

import { useSyncReport } from '@/components/SyncStatus/useSyncStatus';
import { useCardStyle, useDiscoverFilter, useDiscoverView } from '@/lib/discoverPrefs';
import { useNarrow } from '@/lib/hooks/useNarrow';
import { useVaultStats } from '@/lib/hooks/useVaultStats';
import {
  DEFAULT_FILTER,
  discoverable,
  kindCounts,
  orderVaults,
  passes,
  type DiscoverFilter,
} from '@/lib/vaults/discover';

/** Discover's list: every vault, the filters kept per browser, the view and card look, and what the filters leave. */
export function useDiscover() {
  const { stats, isDeployed, sync, settled } = useVaultStats();
  useSyncReport(sync);
  // Until the chain has answered once, the top and the counts are placeholders, not an empty list.
  const loading = sync.hyperevm?.answered === false;
  const [filter, setFilter] = useDiscoverFilter();
  const [view, setView] = useDiscoverView();
  const [look, setLook] = useCardStyle();
  const narrow = useNarrow();
  const set = <K extends keyof DiscoverFilter>(key: K, value: DiscoverFilter[K]) =>
    setFilter({ ...filter, [key]: value });
  const listed = discoverable(stats);
  const shown = orderVaults(
    listed.filter((v) => passes(v, filter)),
    filter.order,
    filter.period,
  );
  return {
    stats,
    isDeployed,
    settled,
    loading,
    filter,
    set,
    reset: () => setFilter(DEFAULT_FILTER),
    view,
    setView,
    look,
    setLook,
    narrow,
    shown,
    counts: kindCounts(listed, filter),
  };
}
