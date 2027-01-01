'use client';

import { useTranslations } from 'next-intl';
import { formatEther, zeroAddress, type Address, type Hex } from 'viem';
import { useConfig, useReadContract, useReadContracts } from 'wagmi';

import { chain, deployment } from '@/lib/config/network';
import { ReferralRouter } from '@/lib/contracts';
import { writeContract } from '@/lib/contracts/write';
import { usePlatformFees } from '@/lib/hooks/usePlatformFees';
import { usePlatformTunables } from '@/lib/hooks/usePlatformTunables';
import { useTx } from '@/lib/hooks/useTx';
import { codeFromKey, isReferralCode, referralKey, ZERO_KEY } from '@/lib/referrals/code';
import type { ReferralTerms } from '@/lib/referrals/earnings';

export const referralRouter: Address | undefined = deployment?.referralRouter;

/** Whether a code has an owner on the router: `owner` is null while the code is empty, invalid or unread. */
export function useCodeOwner(code: string) {
  const valid = isReferralCode(code);
  const read = useReadContract({
    address: referralRouter,
    abi: ReferralRouter.codeOwner,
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
  const r = { address: referralRouter } as const;
  const who = user ?? zeroAddress;
  const reads = useReadContracts({
    contracts: [
      { ...r, abi: ReferralRouter.codeOf, functionName: 'codeOf', args: [who] },
      { ...r, abi: ReferralRouter.referralOf, functionName: 'referralOf', args: [who] },
      { ...r, abi: ReferralRouter.usdcBalance, functionName: 'usdcBalance', args: [who] },
      { ...r, abi: ReferralRouter.hypeBalance, functionName: 'hypeBalance', args: [who] },
    ],
    query: { enabled: Boolean(referralRouter && user), refetchInterval: 30_000 },
  });
  const v = <T>(i: number, fallback: T): T => {
    const result = reads.data?.[i];
    return result?.status === 'success' ? (result.result as T) : fallback;
  };
  const key = v<Hex>(0, ZERO_KEY);
  const [referrer, until, discountUntil] = v<readonly [Address, bigint, bigint]>(1, [zeroAddress, 0n, 0n]);
  return {
    ready: reads.isFetched,
    /** The code `user` registered ("" for none). */
    code: key === ZERO_KEY ? '' : codeFromKey(key),
    /** Their referrer in every vault while the binding lasts, null for none (or run out). */
    referrer: referrer === zeroAddress ? null : referrer,
    /** When the binding ends (seconds), 0 for none. */
    until: Number(until),
    /** Until when they pay no platform entry fee (seconds), 0 for none. */
    discountUntil: Number(discountUntil),
    usdc: v<bigint>(2, 0n),
    hype: v<bigint>(3, 0n),
    refetch: reads.refetch,
  };
}

/** The router's terms: how long a binding lasts and how long a referred user pays no platform entry fee (seconds). */
export function useReferralTerms() {
  const r = { address: referralRouter } as const;
  const reads = useReadContracts({
    contracts: [
      { ...r, abi: ReferralRouter.referralDuration, functionName: 'referralDuration' },
      { ...r, abi: ReferralRouter.refereeDiscount, functionName: 'refereeDiscount' },
    ],
    query: { enabled: Boolean(referralRouter), staleTime: 60_000 },
  });
  const [duration, discount] = reads.data ?? [];
  if (duration?.status !== 'success' || discount?.status !== 'success') return null;
  return { duration: Number(duration.result), discount: Number(discount.result) };
}

/**
 * Everything a referrer's income is counted from (lib/referrals/earnings), as the factory and the router hold it now:
 * null until all of it is read.
 */
export function useReferralEarningTerms(): ReferralTerms | null {
  const fees = usePlatformFees();
  const tunables = usePlatformTunables();
  const terms = useReferralTerms();
  if (!fees || !tunables || !terms) return null;
  return {
    creationShareBps: fees.referralCreationShareBps,
    entryShareBps: fees.referralEntryShareBps,
    perfShareBps: fees.referralPerfShareBps,
    tradeShareBps: fees.referralTradeShareBps,
    platformEntryFeePpm: fees.platformEntryFeePpm,
    platformFeeShareBps: fees.platformFeeShareBps,
    platformTradeFeeBps: tunables.platformTradeFeeBps,
    creationFeeHype: Number(formatEther(fees.creationFee)),
    durationSeconds: terms.duration,
    discountSeconds: terms.discount,
  };
}

/** The router's writes, each through the Terms gate (useTx). */
export function useReferralActions() {
  const config = useConfig();
  const tx = useTx();
  const t = useTranslations('Tx');
  const base = { address: referralRouter ?? zeroAddress, chainId: chain.id } as const;
  const run = (key: string, send: () => ReturnType<typeof writeContract>) =>
    tx.run(send, { title: t(`${key}.title`), note: t.has(`${key}.note`) ? t(`${key}.note`) : undefined });
  return {
    ...tx,
    register: (code: string) =>
      run('registerCode', () =>
        writeContract(config, { ...base, abi: ReferralRouter.register, functionName: 'register', args: [code] }),
      ),
    setReferrer: (code: string) =>
      run('setReferrer', () =>
        writeContract(config, {
          ...base,
          abi: ReferralRouter.setReferrer,
          functionName: 'setReferrer',
          args: [referralKey(code)],
        }),
      ),
    claim: (to: Address) =>
      run('claimReferral', () =>
        writeContract(config, { ...base, abi: ReferralRouter.claim, functionName: 'claim', args: [to] }),
      ),
  };
}
