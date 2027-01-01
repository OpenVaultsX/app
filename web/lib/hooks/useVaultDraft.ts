'use client';

import type { Address } from 'viem';
import { useReadContract } from 'wagmi';

import { chain } from '@/lib/config/network';
import { OpenVault } from '@/lib/contracts';

/**
 * Whether a public vault is a draft: created, not started by its leader (`OpenVault.draft()`). A draft may list more
 * markets (`listMarkets`) and takes no deposit or order until `start`. Vaults of earlier factories have no drafts and
 * no `draft()`: the failed read counts as false. `refetch` after a `listMarkets` or `start` re-reads it.
 */
export function useVaultDraft(vault: Address | undefined) {
  const read = useReadContract({
    address: vault,
    abi: OpenVault.draft,
    functionName: 'draft',
    chainId: chain.id,
    query: { enabled: Boolean(vault), retry: false },
  });
  return {
    draft: read.data === true,
    loading: read.isPending && !read.isError,
    /** The vault answered: it is of a factory with drafts. */
    known: read.isSuccess,
    refetch: read.refetch,
  };
}
