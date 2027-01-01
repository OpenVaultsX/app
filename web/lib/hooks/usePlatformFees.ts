'use client';

import { useReadContracts } from 'wagmi';

import { deployment } from '@/lib/config/network';
import { VaultFactory } from '@/lib/contracts';

export type PlatformFees = {
  /** HYPE (18 decimals) paid to create a vault. */
  creationFee: bigint;
  /** Platform fee on deposits into new vaults, in millionths (1 = 0.0001%). */
  platformEntryFeePpm: number;
  /** Platform's part of the leader's performance fee, in bps of that fee. */
  platformFeeShareBps: number;
  /** Referrers' shares of the platform's part of each fee (VaultFactory.referralShares), in bps of that part. */
  referralCreationShareBps: number;
  referralEntryShareBps: number;
  referralPerfShareBps: number;
  referralTradeShareBps: number;
};

/** What the platform currently charges new vaults (VaultFactory): null until read, or with no factory on the network. */
export function usePlatformFees(): PlatformFees | null {
  const factory = deployment?.factory;
  const reads = useReadContracts({
    contracts: [
      { address: factory, abi: VaultFactory.creationFee, functionName: 'creationFee' },
      { address: factory, abi: VaultFactory.platformEntryFeePpm, functionName: 'platformEntryFeePpm' },
      { address: factory, abi: VaultFactory.platformFeeShareBps, functionName: 'platformFeeShareBps' },
      { address: factory, abi: VaultFactory.referralShares, functionName: 'referralShares' },
    ],
    query: { enabled: Boolean(factory) },
  });
  const [fee, entry, share, referral] = reads.data ?? [];
  if (
    fee?.status !== 'success' ||
    entry?.status !== 'success' ||
    share?.status !== 'success' ||
    referral?.status !== 'success'
  ) {
    return null;
  }
  const [creation, entryShare, perf, trade] = referral.result as readonly [number, number, number, number];
  return {
    creationFee: fee.result as bigint,
    platformEntryFeePpm: Number(entry.result),
    platformFeeShareBps: Number(share.result),
    referralCreationShareBps: Number(creation),
    referralEntryShareBps: Number(entryShare),
    referralPerfShareBps: Number(perf),
    referralTradeShareBps: Number(trade),
  };
}
