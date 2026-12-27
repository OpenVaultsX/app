'use client';

import { useQuery } from '@tanstack/react-query';
import type { Address } from 'viem';

import { isLocal, referralCode } from '@/lib/config/network';
import { getInfoClient } from '@/lib/hyperliquid/clients';
import { accountKeys, readReferral } from '@/lib/vaults/sources/account';

/** Whether the site has a referral code to apply at all (none on the devnet or without NEXT_PUBLIC_REFERRAL_CODE). */
export const referralEnabled = Boolean(referralCode) && !isLocal;

/** The referral code on the vault's HyperCore account, or null if none is set. One cache entry per vault. */
export function useReferral(vault: Address | undefined, enabled = true) {
  return useQuery({
    queryKey: accountKeys.referral(vault),
    enabled: referralEnabled && enabled && Boolean(vault),
    staleTime: 60_000,
    queryFn: () => readReferral(getInfoClient(), vault as Address),
  });
}
