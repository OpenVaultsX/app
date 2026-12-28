'use client';

import { useTranslations } from 'next-intl';
import { zeroAddress, type Address, type Hex } from 'viem';
import { useConfig, useReadContract, useReadContracts } from 'wagmi';

import { chain, deployment } from '@/lib/config/network';
import { referralRouterAbi } from '@/lib/contracts';
import { writeContract } from '@/lib/contracts/write';
import { useTx } from '@/lib/hooks/useTx';
import { codeFromKey, isReferralCode, referralKey, ZERO_KEY } from '@/lib/referrals/code';

export const referralRouter: Address | undefined = deployment?.referralRouter;

/** Whether a code has an owner on the router: `owner` is null while the code is empty, invalid or unread. */
export function useCodeOwner(code: string) {
  const valid = isReferralCode(code);
  const read = useReadContract({
    address: referralRouter,
    abi: referralRouterAbi,
    functionName: 'codeOwner',
    args: [referralKey(code)],
    query: { enabled: Boolean(referralRouter) && valid },
  });
  const owner = read.data && read.data !== zeroAddress ? read.data : null;
  return {
    valid,
    owner,
    /** Read and nobody owns it. */
    unknown: valid && read.isFetched && owner === null,
    loading: valid && read.isLoading,
  };
}

/** What the router keeps about `user`: their code, their referrer and what they are owed. */
export function useReferralAccount(user: Address | undefined) {
  const r = { address: referralRouter, abi: referralRouterAbi } as const;
  const who = user ?? zeroAddress;
  const reads = useReadContracts({
    contracts: [
      { ...r, functionName: 'codeOf', args: [who] },
      { ...r, functionName: 'referrerOf', args: [who] },
      { ...r, functionName: 'usdcBalance', args: [who] },
      { ...r, functionName: 'hypeBalance', args: [who] },
    ],
    query: { enabled: Boolean(referralRouter && user), refetchInterval: 30_000 },
  });
  const v = <T>(i: number, fallback: T): T => {
    const result = reads.data?.[i];
    return result?.status === 'success' ? (result.result as T) : fallback;
  };
  const key = v<Hex>(0, ZERO_KEY);
  const referrer = v<Address>(1, zeroAddress);
  return {
    ready: reads.isFetched,
    /** The code `user` registered ("" for none). */
    code: key === ZERO_KEY ? '' : codeFromKey(key),
    /** Their referrer in every vault, null for none. */
    referrer: referrer === zeroAddress ? null : referrer,
    usdc: v<bigint>(2, 0n),
    hype: v<bigint>(3, 0n),
    refetch: reads.refetch,
  };
}

/** The router's writes, each through the Terms gate (useTx). */
export function useReferralActions() {
  const config = useConfig();
  const tx = useTx();
  const t = useTranslations('Tx');
  const base = { address: referralRouter ?? zeroAddress, abi: referralRouterAbi, chainId: chain.id } as const;
  const run = (key: string, send: () => ReturnType<typeof writeContract>) =>
    tx.run(send, { title: t(`${key}.title`), note: t.has(`${key}.note`) ? t(`${key}.note`) : undefined });
  return {
    ...tx,
    register: (code: string) =>
      run('registerCode', () => writeContract(config, { ...base, functionName: 'register', args: [code] })),
    setReferrer: (code: string) =>
      run('setReferrer', () =>
        writeContract(config, { ...base, functionName: 'setReferrer', args: [referralKey(code)] }),
      ),
    claim: (to: Address) =>
      run('claimReferral', () => writeContract(config, { ...base, functionName: 'claim', args: [to] })),
  };
}
