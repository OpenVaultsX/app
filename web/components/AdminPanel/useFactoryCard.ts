'use client';

import type { Abi, Address } from 'viem';
import { useAccount } from 'wagmi';

import { vaultFactoryAbi } from '@/lib/contracts';
import { sameAddress } from '@/lib/utils/address';

import type { Limits, Send } from './admin';
import { useFactorySettings } from './useFactorySettings';

/** VaultFactory's settings, whether the wallet owns it, and the owner's calls to it. */
export function useFactoryCard(factory: Address, send: Send) {
  const { address: user } = useAccount();
  const s = useFactorySettings(factory);
  const isOwner = sameAddress(user, s.owner);

  const factoryCall = (functionName: string, args: unknown[]) =>
    send(factory, vaultFactoryAbi as Abi, functionName, args);
  const setLimit = (key: keyof Limits, value: number | bigint | null) =>
    value === null || !s.limits ? null : factoryCall('setLimits', [{ ...s.limits, [key]: value }]);

  return { s, isOwner, factoryCall, setLimit };
}
