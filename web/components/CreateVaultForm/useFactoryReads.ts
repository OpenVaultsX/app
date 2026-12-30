import { useMemo } from 'react';
import { useReadContract, useReadContracts } from 'wagmi';

import { deployment } from '@/lib/config/network';
import { vaultFactoryAbi } from '@/lib/contracts';
import { allowedHip3Dexes, allowedSpotOracles, readLimits } from '@/lib/create/formMath';

/** What the create form reads from VaultFactory: fees, limits and the markets a strict vault may list. */
export function useFactoryReads() {
  const factory = deployment?.factory;
  const creationFee = useReadContract({
    address: factory,
    abi: vaultFactoryAbi,
    functionName: 'creationFee',
    query: { enabled: Boolean(factory) },
  });

  const minCoreGas = useReadContract({
    address: factory,
    abi: vaultFactoryAbi,
    functionName: 'minCoreGas',
    query: { enabled: Boolean(factory) },
  });

  // The owner can pause creation (VaultFactory.setCreationPaused); the form then says so instead of a reverting send.
  const creationPaused = useReadContract({
    address: factory,
    abi: vaultFactoryAbi,
    functionName: 'creationPaused',
    query: { enabled: Boolean(factory) },
  });

  const platformShare = useReadContract({
    address: factory,
    abi: vaultFactoryAbi,
    functionName: 'platformFeeShareBps',
    query: { enabled: Boolean(factory) },
  });
  const limits = useReadContract({
    address: factory,
    abi: vaultFactoryAbi,
    functionName: 'limits',
    query: { enabled: Boolean(factory) },
  });
  // Spot pairs a strict vault may list: those the platform currently allows (VaultFactory.spotOracle > 0).
  const spotList = useReadContract({
    address: factory,
    abi: vaultFactoryAbi,
    functionName: 'spotMarkets',
    query: { enabled: Boolean(factory) },
  });
  const spotOracles = useReadContracts({
    contracts: (spotList.data ?? []).map((spotIndex) => ({
      address: factory,
      abi: vaultFactoryAbi,
      functionName: 'spotOracle' as const,
      args: [spotIndex] as const,
    })),
    query: { enabled: Boolean(spotList.data?.length) },
  });
  // HIP-3 dexes the platform allows (VaultFactory.hip3Dex); a strict vault may list their perps.
  const hip3List = useReadContract({
    address: factory,
    abi: vaultFactoryAbi,
    functionName: 'hip3Dexes',
    query: { enabled: Boolean(factory) },
  });
  const hip3Allowed = useReadContracts({
    contracts: (hip3List.data ?? []).map((dex) => ({
      address: factory,
      abi: vaultFactoryAbi,
      functionName: 'hip3Dex' as const,
      args: [dex] as const,
    })),
    query: { enabled: Boolean(hip3List.data?.length) },
  });
  const allowedHip3 = useMemo(
    () => allowedHip3Dexes(hip3List.data ?? [], hip3Allowed.data),
    [hip3List.data, hip3Allowed.data],
  );
  const allowedSpots = useMemo(
    () => allowedSpotOracles(spotList.data ?? [], spotOracles.data),
    [spotList.data, spotOracles.data],
  );

  // Ranges follow what the platform currently allows new vaults (VaultFactory.limits).
  const limit = useMemo(() => readLimits(limits.data), [limits.data]);

  return {
    factory,
    creationFee: creationFee.data,
    minCoreGas: minCoreGas.data,
    platformShare: platformShare.data,
    paused: creationPaused.data === true,
    limit,
    /** `limit` is the platform's own, not the fallback shown until it is read. */
    limitsRead: limits.data !== undefined,
    allowedHip3,
    allowedSpots,
  };
}
