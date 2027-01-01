'use client';

import { useAccount } from 'wagmi';

/** Whether a wallet is connected, so the badge says who owns the contract or asks to connect. */
export function useOwnerBadge() {
  const { address: user } = useAccount();
  return { connected: Boolean(user) };
}
