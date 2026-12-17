'use client';

import type { Address } from 'viem';
import { useReadContract } from 'wagmi';

import { chain, deployment } from '@/lib/config/network';
import { vaultFactoryAbi } from '@/lib/contracts';
import { factoryCheck, type FactoryCheck } from '@/lib/vaults/factoryCheck';

/** Asks this site's VaultFactory whether `vault` is one of its vaults (see factoryCheck). */
export function useFactoryVault(vault: Address): FactoryCheck {
  const factory = deployment?.factory;
  const read = useReadContract({
    address: factory,
    abi: vaultFactoryAbi,
    functionName: 'isVault',
    args: [vault],
    chainId: chain.id,
    // A factory never forgets a vault: one answer is enough.
    query: { enabled: Boolean(factory), staleTime: Infinity },
  });
  return factoryCheck({ factory, isPending: read.isPending, isError: read.isError, data: read.data });
}
