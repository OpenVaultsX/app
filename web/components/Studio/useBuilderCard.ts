'use client';

import { zeroAddress, type Address } from 'viem';
import { useReadContract, useReadContracts } from 'wagmi';

import { chain, deployment } from '@/lib/config/network';
import { OpenVault, VaultFactory } from '@/lib/contracts';
import { useVaultActions } from '@/lib/hooks/useVaultActions';

type Builder = { builder: Address | undefined; rate: bigint | undefined };

/** Whether the factory's builder fee (address or rate) is not the one the vault approves, once all four are read. */
export function builderDiffers(own: Builder, platform: Builder): boolean {
  const { builder, rate } = own;
  const { builder: next, rate: nextRate } = platform;
  return (
    builder !== undefined &&
    rate !== undefined &&
    next !== undefined &&
    nextRate !== undefined &&
    next !== zeroAddress &&
    (next.toLowerCase() !== builder.toLowerCase() || nextRate !== rate)
  );
}

/** The builder fee the vault's HyperCore account approves against the factory's current one, and the approval. */
export function useBuilderCard(vault: Address) {
  const actions = useVaultActions(vault);
  const own = useReadContracts({
    contracts: [
      { address: vault, abi: OpenVault.builder, functionName: 'builder' },
      { address: vault, abi: OpenVault.builderMaxFeeRate, functionName: 'builderMaxFeeRate' },
    ],
    query: { refetchInterval: 30_000 },
  });
  const factory = { address: deployment?.factory, chainId: chain.id } as const;
  const platform = useReadContracts({
    contracts: [
      { ...factory, abi: VaultFactory.builder, functionName: 'builder' },
      { ...factory, abi: VaultFactory.builderMaxFeeRate, functionName: 'builderMaxFeeRate' },
    ],
    query: { enabled: Boolean(deployment?.factory), refetchInterval: 60_000 },
  });
  const cap = useReadContract({
    ...factory,
    abi: VaultFactory.MAX_BUILDER_FEE_RATE,
    functionName: 'MAX_BUILDER_FEE_RATE',
    query: { enabled: Boolean(deployment?.factory), staleTime: Infinity },
  });
  const builder = own.data?.[0]?.result;
  const rate = own.data?.[1]?.result;
  const next = platform.data?.[0]?.result;
  const nextRate = platform.data?.[1]?.result;
  const differs = builderDiffers({ builder, rate }, { builder: next, rate: nextRate });

  return {
    builder,
    rate,
    /** The factory's builder and rate, only while they differ from the vault's. */
    platform: differs && next !== undefined && nextRate !== undefined ? { builder: next, rate: nextRate } : null,
    raise: differs && nextRate !== undefined && rate !== undefined && nextRate > rate,
    capRate: cap.data,
    pending: actions.pending,
    error: actions.error,
    approve: () => void actions.approveBuilder(),
  };
}
