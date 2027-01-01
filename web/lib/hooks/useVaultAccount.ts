'use client';

import { zeroAddress, type Address } from 'viem';
import { useAccount, useReadContract, useReadContracts } from 'wagmi';

import { deployment, usdcAddress } from '@/lib/config/network';
import { erc20Abi, VaultAccount, VaultAccountFactory } from '@/lib/contracts';

export type VaultAccountState = {
  address: Address;
  /** USD in the vault, 6 decimals. */
  equity: bigint;
  /** Unix seconds when Hyperliquid's lock on the last deposit ends. */
  lockedUntil: number;
  /** USDC on HyperCore outside the vault (e.g. on its way out). */
  onCore: bigint;
  /** USDC on HyperEVM waiting to be paid to the owner. */
  claimable: bigint;
  /** The first deposit arrived on HyperCore and waits to go into this vault (`investPending`, anyone may). */
  pendingHere: boolean;
};

/** The connected wallet's personal account (one for all Hyperliquid vaults), its position in `target`, and what a
 * deposit needs. */
export function useVaultAccount(target: Address) {
  const { address: user } = useAccount();
  const factory = deployment?.accountFactory;
  const me = user ?? zeroAddress;

  const base = useReadContracts({
    contracts: [
      { address: factory, abi: VaultAccountFactory.accountOf, functionName: 'accountOf', args: [me] },
      { address: factory, abi: VaultAccountFactory.platformEntryFeeBps, functionName: 'platformEntryFeeBps' },
      { address: factory, abi: VaultAccountFactory.depositsPaused, functionName: 'depositsPaused' },
      { address: factory, abi: VaultAccountFactory.targetPaused, functionName: 'targetPaused', args: [target] },
      { address: usdcAddress, abi: erc20Abi, functionName: 'balanceOf', args: [me] },
      { address: usdcAddress, abi: erc20Abi, functionName: 'allowance', args: [me, factory ?? zeroAddress] },
    ],
    query: { enabled: Boolean(factory), refetchInterval: 8_000 },
  });
  const value = <T>(i: number, fallback: T): T => {
    const result = base.data?.[i];
    return result?.status === 'success' ? (result.result as T) : fallback;
  };
  const accountAddress = value<Address>(0, zeroAddress);
  const hasAccount = accountAddress !== zeroAddress;

  const position = useReadContract({
    address: hasAccount ? accountAddress : undefined,
    abi: VaultAccount.position,
    functionName: 'position',
    args: [target],
    query: { enabled: hasAccount, refetchInterval: 5_000 },
  });
  const [equity, lockedUntil, onCore, claimable] = (position.data as
    readonly [bigint, bigint, bigint, bigint] | undefined) ?? [0n, 0n, 0n, 0n];
  const pendingTarget = useReadContract({
    address: hasAccount ? accountAddress : undefined,
    abi: VaultAccount.pendingTarget,
    functionName: 'pendingTarget',
    query: { enabled: hasAccount, refetchInterval: 4_000 },
  });
  const pendingHere = (pendingTarget.data ?? zeroAddress).toLowerCase() === target.toLowerCase();

  return {
    user,
    factory,
    account: hasAccount
      ? ({
          address: accountAddress,
          equity,
          lockedUntil: Number(lockedUntil),
          onCore,
          claimable,
          pendingHere,
        } as VaultAccountState)
      : null,
    feeBps: value(1, 0),
    paused: value(2, false) || value(3, false),
    usdcBalance: value(4, 0n),
    allowance: value(5, 0n),
  };
}
