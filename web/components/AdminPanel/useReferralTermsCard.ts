'use client';

import type { Abi } from 'viem';
import { useAccount, useReadContract } from 'wagmi';

import { referralRouterAbi, ReferralRouter } from '@/lib/contracts';
import { referralRouter, useReferralTerms } from '@/lib/hooks/useReferrals';
import { DAY } from '@/lib/math/thresholds';
import { sameAddress } from '@/lib/utils/address';

import type { Send } from './admin';

/** ReferralRouter's terms, whether the wallet owns it, and the call that changes one term. */
export function useReferralTermsCard(send: Send) {
  const { address: user } = useAccount();
  const owner = useReadContract({
    address: referralRouter,
    abi: ReferralRouter.owner,
    functionName: 'owner',
    query: { enabled: Boolean(referralRouter) },
  });
  const isOwner = sameAddress(user, owner.data);
  const terms = useReferralTerms();

  // setReferralTerms takes both values: the current ones with one replaced.
  const set = (key: 'duration' | 'discount', days: number | null) => {
    if (days === null || !terms || !referralRouter) return null;
    const next = { ...terms, [key]: days * DAY };
    return send(referralRouter, referralRouterAbi as Abi, 'setReferralTerms', [next.duration, next.discount]);
  };

  return { deployed: Boolean(referralRouter), isOwner, terms, set };
}
