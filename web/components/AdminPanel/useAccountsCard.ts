'use client';

import { formatEther, type Abi, type Address } from 'viem';
import { useAccount, useBalance, useReadContracts } from 'wagmi';

import { chain, deployment } from '@/lib/config/network';
import { vaultAccountFactoryAbi, VaultAccountFactory } from '@/lib/contracts';
import { sameAddress } from '@/lib/utils/address';

import type { Send } from './admin';

/** VaultAccountFactory's settings, read live, and the owner's calls to it. */
export function useAccountsCard(send: Send) {
  const { address: user } = useAccount();
  const accountFactory = deployment?.accountFactory;

  const a = { address: accountFactory } as const;
  const accountReads = useReadContracts({
    contracts: [
      { ...a, abi: VaultAccountFactory.owner, functionName: 'owner' },
      { ...a, abi: VaultAccountFactory.platformEntryFeeBps, functionName: 'platformEntryFeeBps' },
      { ...a, abi: VaultAccountFactory.gasPerAccount, functionName: 'gasPerAccount' },
      { ...a, abi: VaultAccountFactory.depositsPaused, functionName: 'depositsPaused' },
      { ...a, abi: VaultAccountFactory.accountCount, functionName: 'accountCount' },
    ],
    query: { enabled: Boolean(accountFactory) },
  });
  const accountOwner = accountReads.data?.[0]?.result as Address | undefined;
  const accountEntryFee = (accountReads.data?.[1]?.result as number | undefined) ?? 0;
  const gasPerAccount = (accountReads.data?.[2]?.result as bigint | undefined) ?? 0n;
  const accountsPaused = (accountReads.data?.[3]?.result as boolean | undefined) ?? false;
  const accountCount = (accountReads.data?.[4]?.result as bigint | undefined) ?? 0n;
  const accountFactoryHype = useBalance({ address: accountFactory, chainId: chain.id });
  const isAccountOwner = sameAddress(user, accountOwner);

  const accountCall = (functionName: string, args: unknown[]) =>
    send(accountFactory, vaultAccountFactoryAbi as Abi, functionName, args);

  return {
    deployed: Boolean(accountFactory),
    isAccountOwner,
    accountEntryFee,
    gasPerAccount,
    accountsPaused,
    accountCount,
    factoryHype: accountFactoryHype.data ? formatEther(accountFactoryHype.data.value) : null,
    accountCall,
  };
}
