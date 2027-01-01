import { useMemo } from 'react';
import { useReadContract, useReadContracts } from 'wagmi';

import { deployment } from '@/lib/config/network';
import { VaultFactory } from '@/lib/contracts';
import { allowedHip3Dexes, allowedSpotOracles, readLimits } from '@/lib/create/formMath';

/** What the create form reads from VaultFactory: fees, limits and the markets a strict vault may list. */
export function useFactoryReads() {
  const factory = deployment?.factory;
  const creationFee = useReadContract({
    address: factory,
    abi: VaultFactory.creationFee,
    functionName: 'creationFee',
    query: { enabled: Boolean(factory) },
  });

  const minCoreGas = useReadContract({
    address: factory,
    abi: VaultFactory.minCoreGas,
    functionName: 'minCoreGas',
    query: { enabled: Boolean(factory) },
  });

  const platformShare = useReadContract({
    address: factory,
    abi: VaultFactory.platformFeeShareBps,
    functionName: 'platformFeeShareBps',
    query: { enabled: Boolean(factory) },
  });
  const limits = useReadContract({
    address: factory,
    abi: VaultFactory.limits,
    functionName: 'limits',
    query: { enabled: Boolean(factory) },
  });
  // Spot pairs a strict vault may list: those the platform currently allows (VaultFactory.spotOracle > 0).
  const spotList = useReadContract({
    address: factory,
    abi: VaultFactory.spotMarkets,
    functionName: 'spotMarkets',
    query: { enabled: Boolean(factory) },
  });
  const spotOracles = useReadContracts({
    contracts: (spotList.data ?? []).map((spotIndex) => ({
      address: factory,
      abi: VaultFactory.spotOracle,
      functionName: 'spotOracle' as const,
      args: [spotIndex] as const,
    })),
    query: { enabled: Boolean(spotList.data?.length) },
  });
  // HIP-3 dexes the platform allows (VaultFactory.hip3Dex); a strict vault may list their perps.
  const hip3List = useReadContract({
    address: factory,
    abi: VaultFactory.hip3Dexes,
    functionName: 'hip3Dexes',
    query: { enabled: Boolean(factory) },
  });
  const hip3Allowed = useReadContracts({
    contracts: (hip3List.data ?? []).map((dex) => ({
      address: factory,
      abi: VaultFactory.hip3Dex,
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
    limit,
    /** `limit` is the platform's own, not the fallback shown until it is read. */
    limitsRead: limits.data !== undefined,
    allowedHip3,
    allowedSpots,
  };
}
