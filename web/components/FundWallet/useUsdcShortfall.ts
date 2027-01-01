'use client';

import { useHyperEvmBalances } from '@/lib/hooks/useHyperEvmBalances';

/** The wallet's USDC on HyperEVM when there is none, or less than the amount typed; null when nothing is short. */
export function useUsdcShortfall(amount: bigint) {
  const { usdc } = useHyperEvmBalances();
  return { usdc: usdc === undefined || (usdc > 0n && amount <= usdc) ? null : usdc };
}
