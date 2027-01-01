'use client';

import { useSearchParams } from 'next/navigation';

import { useRouter } from '@/i18n/routing';
import { useSavedVaults } from '@/lib/hooks/useStored';
import { useVaultStats } from '@/lib/hooks/useVaultStats';
import { parseCompare, toggleCompare } from '@/lib/vaults/deck';
import { pickVaults } from '@/lib/vaults/discover';

/** The vaults in the link (`?v=`), the saved ones to pick from, and a pick that rewrites the link. */
export function useCompare() {
  const router = useRouter();
  const picked = parseCompare(useSearchParams().get('v'));
  const { stats } = useVaultStats();
  const [saved] = useSavedVaults();
  return {
    picked,
    vaults: pickVaults(stats, picked),
    savedRows: pickVaults(stats, saved),
    isPicked: (address: string) => picked.includes(address.toLowerCase()),
    toggle: (address: string) => {
      const next = toggleCompare(picked, address);
      if (!next.refused) router.replace(`/compare?v=${next.picks.join(',')}`);
    },
  };
}
