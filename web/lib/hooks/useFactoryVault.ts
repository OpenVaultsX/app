'use client';

import type { Address } from 'viem';
import { useReadContracts } from 'wagmi';

import { chain, factories, factoryAt, type Factory } from '@/lib/config/network';
import { VaultFactory } from '@/lib/contracts';
import { factoryCheck, type FactoryCheck } from '@/lib/vaults/factoryCheck';

/**
 * Asks every VaultFactory this site reads whether `vault` is one of its vaults (see factoryCheck), and which one: the
 * vault page and the terminal open for a vault of any of them, and the factory tells where its profile lives.
 */
export function useFactoryVault(vault: Address): { check: FactoryCheck; factory: Factory | undefined } {
  const reads = useReadContracts({
    contracts: factories.map((f) => ({
      address: f.address,
      abi: VaultFactory.isVault,
      functionName: 'isVault' as const,
      args: [vault] as const,
      chainId: chain.id,
    })),
    // A factory never forgets a vault: one answer is enough.
    query: { enabled: factories.length > 0, staleTime: Infinity },
  });
  const result = factoryCheck(
    factories.map((f, i) => {
      const read = reads.data?.[i];
      return {
        factory: f.address,
        isPending: reads.isPending || read === undefined,
        isError: reads.isError || read?.status === 'failure',
        data: read?.status === 'success' ? (read.result as boolean) : undefined,
      };
    }),
  );
  return { check: result.check, factory: factoryAt(result.factory) };
}
