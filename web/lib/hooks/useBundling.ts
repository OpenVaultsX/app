'use client';

import { useAccount, useCapabilities } from 'wagmi';

import { chain } from '@/lib/config/network';
import { bundlingOf, type Bundling } from '@/lib/contracts/bundles';

/** How the connected wallet takes several calls on this chain (lib/contracts/bundles); 'none' until it says. */
export function useBundling(): Bundling {
  const { address } = useAccount();
  const capabilities = useCapabilities({
    account: address,
    chainId: chain.id,
    query: { enabled: Boolean(address), retry: false, staleTime: 5 * 60_000 },
  });
  return capabilities.isSuccess ? bundlingOf(capabilities.data) : 'none';
}
