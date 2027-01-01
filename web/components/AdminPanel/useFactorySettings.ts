import { zeroAddress, type Address } from 'viem';
import { useReadContracts } from 'wagmi';

import { VaultFactory } from '@/lib/contracts';
import { TradingMode } from '@/lib/types/vault';

import type { Limits } from './admin';

/** Every VaultFactory setting and hard cap the admin panel shows, read live in one batch. */
export const useFactorySettings = (factory: Address | undefined) => {
  const f = { address: factory } as const;
  const factoryReads = useReadContracts({
    contracts: [
      { ...f, abi: VaultFactory.owner, functionName: 'owner' },
      { ...f, abi: VaultFactory.pendingOwner, functionName: 'pendingOwner' },
      { ...f, abi: VaultFactory.creationPaused, functionName: 'creationPaused' },
      { ...f, abi: VaultFactory.modeEnabled, functionName: 'modeEnabled', args: [TradingMode.Agent] },
      { ...f, abi: VaultFactory.modeEnabled, functionName: 'modeEnabled', args: [TradingMode.Strict] },
      { ...f, abi: VaultFactory.creationFee, functionName: 'creationFee' },
      { ...f, abi: VaultFactory.platformFeeShareBps, functionName: 'platformFeeShareBps' },
      { ...f, abi: VaultFactory.platformEntryFeePpm, functionName: 'platformEntryFeePpm' },
      { ...f, abi: VaultFactory.builder, functionName: 'builder' },
      { ...f, abi: VaultFactory.builderMaxFeeRate, functionName: 'builderMaxFeeRate' },
      { ...f, abi: VaultFactory.feeRouter, functionName: 'feeRouter' },
      { ...f, abi: VaultFactory.limits, functionName: 'limits' },
      { ...f, abi: VaultFactory.vaultCount, functionName: 'vaultCount' },
      { ...f, abi: VaultFactory.MAX_PERFORMANCE_FEE_BPS, functionName: 'MAX_PERFORMANCE_FEE_BPS' },
      { ...f, abi: VaultFactory.MAX_ENTRY_FEE_BPS, functionName: 'MAX_ENTRY_FEE_BPS' },
      { ...f, abi: VaultFactory.MAX_CLOSE_FEE_BPS, functionName: 'MAX_CLOSE_FEE_BPS' },
      { ...f, abi: VaultFactory.MAX_PRICE_BAND_BPS, functionName: 'MAX_PRICE_BAND_BPS' },
      { ...f, abi: VaultFactory.MAX_PLATFORM_FEE_SHARE_BPS, functionName: 'MAX_PLATFORM_FEE_SHARE_BPS' },
      { ...f, abi: VaultFactory.MAX_PLATFORM_ENTRY_FEE_PPM, functionName: 'MAX_PLATFORM_ENTRY_FEE_PPM' },
      { ...f, abi: VaultFactory.MIN_SEED, functionName: 'MIN_SEED' },
      { ...f, abi: VaultFactory.minCoreGas, functionName: 'minCoreGas' },
    ],
    query: { enabled: Boolean(factory) },
  });
  const v = <T>(i: number, fallback: T): T => {
    const result = factoryReads.data?.[i];
    return result?.status === 'success' ? (result.result as T) : fallback;
  };
  return {
    owner: v<Address>(0, zeroAddress),
    pendingOwner: v<Address>(1, zeroAddress),
    paused: v(2, false),
    agentOn: v(3, true),
    strictOn: v(4, true),
    creationFee: v(5, 0n),
    feeShare: v(6, 0),
    /** Millionths (1 = 0.0001%). */
    entryFeePpm: v(7, 0),
    builder: v<Address>(8, zeroAddress),
    builderRate: v(9, 0n),
    router: v<Address>(10, zeroAddress),
    limits: v<Limits | null>(11, null),
    vaultCount: v(12, 0n),
    caps: {
      performance: v(13, 0),
      entry: v(14, 0),
      close: v(15, 0),
      band: v(16, 0),
      feeShare: v(17, 0),
      /** Millionths. */
      platformEntryPpm: v(18, 0),
      seed: v(19, 0n),
    },
    minCoreGas: v(20, 0n),
  };
};

export type FactorySettings = ReturnType<typeof useFactorySettings>;
