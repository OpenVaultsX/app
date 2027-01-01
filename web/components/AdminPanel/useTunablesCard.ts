'use client';

import type { Abi, Address } from 'viem';
import { useAccount, useReadContract } from 'wagmi';

import { vaultFactoryAbi, VaultFactory } from '@/lib/contracts';
import { usePlatformTunables, type PlatformTunables } from '@/lib/hooks/usePlatformTunables';
import { sameAddress } from '@/lib/utils/address';

import type { Send } from './admin';

/** VaultFactory.tunables(), whether the wallet owns the factory, and the call that changes one field. */
export function useTunablesCard(factory: Address, send: Send) {
  const { address: user } = useAccount();
  const owner = useReadContract({ address: factory, abi: VaultFactory.owner, functionName: 'owner' });
  const isOwner = sameAddress(user, owner.data);
  const tunables = usePlatformTunables();

  // setTunables takes the whole struct: the current values with one field replaced.
  const setTunable = (key: keyof PlatformTunables, value: number | bigint | boolean | null) => {
    if (value === null || !tunables) return null;
    const next = { ...tunables, [key]: value };
    // The number fields are uint16 or uint32: viem takes them as numbers.
    return send(factory, vaultFactoryAbi as Abi, 'setTunables', [
      { ...next, minWithdrawal: Number(next.minWithdrawal) },
    ]);
  };

  return { isOwner, tunables, setTunable };
}
