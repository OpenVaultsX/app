import { zeroAddress, type Address } from 'viem';
import { useReadContracts } from 'wagmi';

import { vaultFactoryAbi } from '@/lib/contracts';
import { TradingMode } from '@/lib/types/vault';

import type { Limits } from './admin';

/** Every VaultFactory setting and hard cap the admin panel shows, read live in one batch. */
export const useFactorySettings = (factory: Address | undefined) => {
  const f = { address: factory, abi: vaultFactoryAbi } as const;
  const factoryReads = useReadContracts({
    contracts: [
      { ...f, functionName: 'owner' },
      { ...f, functionName: 'pendingOwner' },
      { ...f, functionName: 'creationPaused' },
      { ...f, functionName: 'modeEnabled', args: [TradingMode.Agent] },
      { ...f, functionName: 'modeEnabled', args: [TradingMode.Strict] },
      { ...f, functionName: 'creationFee' },
      { ...f, functionName: 'platformFeeShareBps' },
      { ...f, functionName: 'platformEntryFeePpm' },
      { ...f, functionName: 'builder' },
      { ...f, functionName: 'builderMaxFeeRate' },
      { ...f, functionName: 'feeRouter' },
      { ...f, functionName: 'limits' },
      { ...f, functionName: 'vaultCount' },
      { ...f, functionName: 'MAX_PERFORMANCE_FEE_BPS' },
      { ...f, functionName: 'MAX_ENTRY_FEE_BPS' },
      { ...f, functionName: 'MAX_CLOSE_FEE_BPS' },
      { ...f, functionName: 'MAX_CLOSE_SLIPPAGE_BPS' },
      { ...f, functionName: 'MAX_PRICE_BAND_BPS' },
      { ...f, functionName: 'MAX_PLATFORM_FEE_SHARE_BPS' },
      { ...f, functionName: 'MAX_PLATFORM_ENTRY_FEE_PPM' },
      { ...f, functionName: 'MIN_SEED' },
      { ...f, functionName: 'minCoreGas' },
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
      slippage: v(16, 0),
      band: v(17, 0),
      feeShare: v(18, 0),
      /** Millionths. */
      platformEntryPpm: v(19, 0),
      seed: v(20, 0n),
    },
    minCoreGas: v(21, 0n),
  };
};

export type FactorySettings = ReturnType<typeof useFactorySettings>;
