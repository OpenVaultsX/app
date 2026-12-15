'use client';

import { useQuery } from '@tanstack/react-query';
import type { Address } from 'viem';

import { isLocal, referralCode } from '@/lib/config/network';
import { getInfoClient } from '@/lib/hyperliquid/clients';

/** The referral code on the vault's HyperCore account, or null if none is set. Disabled on the devnet. */
export function useReferral(vault: Address) {
  return useQuery({
    queryKey: ['referral', vault],
    enabled: Boolean(referralCode) && !isLocal,
    queryFn: async () => (await getInfoClient().referral({ user: vault })).referredBy?.code ?? null,
  });
}
