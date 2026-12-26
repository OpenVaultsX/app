'use client';

import { useReadContracts } from 'wagmi';

import { deployment } from '@/lib/config/network';
import { vaultFactoryAbi } from '@/lib/contracts';

export type PlatformFees = {
  /** HYPE (18 decimals) paid to create a vault. */
  creationFee: bigint;
  /** Platform fee on deposits into new vaults, in bps. */
  platformEntryFeeBps: number;
  /** Platform's part of the leader's performance fee, in bps of that fee. */
  platformFeeShareBps: number;
};

/** What the platform currently charges new vaults (VaultFactory): null until read, or with no factory on the network. */
export function usePlatformFees(): PlatformFees | null {
  const factory = deployment?.factory;
  const reads = useReadContracts({
    contracts: [
      { address: factory, abi: vaultFactoryAbi, functionName: 'creationFee' },
      { address: factory, abi: vaultFactoryAbi, functionName: 'platformEntryFeeBps' },
      { address: factory, abi: vaultFactoryAbi, functionName: 'platformFeeShareBps' },
    ],
    query: { enabled: Boolean(factory) },
  });
  const [fee, entry, share] = reads.data ?? [];
  if (fee?.status !== 'success' || entry?.status !== 'success' || share?.status !== 'success') return null;
  return {
    creationFee: fee.result as bigint,
    platformEntryFeeBps: Number(entry.result),
    platformFeeShareBps: Number(share.result),
  };
}
