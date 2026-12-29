'use client';

import { useQuery } from '@tanstack/react-query';
import { zeroAddress } from 'viem';

import { builderFee, isLocal } from '@/lib/config/network';
import type { VaultDetails } from '@/lib/hooks/useVault';
import { getInfoClient } from '@/lib/hyperliquid/clients';
import { builderEligible, chooseBuilder, type BuilderChoice } from '@/lib/vaults/builder';

/**
 * The builder an API order of this vault carries (lib/vaults/builder): the vault's own approved builders, never a
 * global one. The leader referrer's eligibility (100 USDC of perp account value on HyperCore, knowledge V10) is read
 * from Hyperliquid once per address and kept for a while; while it is unknown, or when the read fails, the platform
 * builder goes instead, so trading never waits for or fails on it. The devnet has no Hyperliquid: platform builder.
 */
export function useBuilderChoice(details: VaultDetails | null | undefined): BuilderChoice | null {
  const referrer = details?.referrerBuilder ?? zeroAddress;
  const eligible = useQuery({
    queryKey: ['builder-eligible', referrer.toLowerCase()],
    enabled: !isLocal && referrer !== zeroAddress && builderFee > 0,
    staleTime: 5 * 60_000,
    retry: 1,
    queryFn: async () => {
      const state = await getInfoClient().clearinghouseState({ user: referrer });
      return builderEligible(Number(state.marginSummary.accountValue));
    },
  });
  if (!details) return null;
  return chooseBuilder({
    siteFee: builderFee,
    platform: details.builder,
    platformMax: details.builderMaxFeeRate,
    referrer,
    referrerMax: details.referrerBuilderMaxFeeRate,
    referrerEligible: eligible.data ?? null,
  });
}
