'use client';

import { useQueries, type UseQueryResult } from '@tanstack/react-query';
import type { Address } from 'viem';

import { getInfoClient } from '@/lib/hyperliquid/clients';

/** What the vault list shows about a native Hyperliquid vault beyond the stats file. */
export type VaultFacts = {
  /** Hyperliquid usually cuts the follower list at 100, so exactly 100 reads as "100 or more" (`followersCapped`). */
  followers: number;
  followersCapped: boolean;
  leaderShare: number;
  leaderFee: number;
};

/** Hyperliquid's vaultDetails lists at most this many followers. */
export const FOLLOWERS_CAP = 100;
// vaultDetails weighs 20 of the 1200 per minute Hyperliquid allows an IP; 40 a minute leaves room for the rest of the app.
const MAX_CONCURRENT = 4;
const MAX_PER_MINUTE = 40;
const MINUTE = 60_000;

let active = 0;
let pausedUntil = 0;
const started: number[] = [];
const waiters = new Set<() => void>();

const wake = () => {
  const all = [...waiters];
  waiters.clear();
  all.forEach((resolve) => resolve());
};

async function acquire(signal: AbortSignal) {
  for (;;) {
    if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
    const now = Date.now();
    if (now < pausedUntil) throw new Error('Hyperliquid details paused after an error');
    while (started.length && started[0] <= now - MINUTE) started.shift();
    if (active < MAX_CONCURRENT && started.length < MAX_PER_MINUTE) {
      active++;
      started.push(now);
      return;
    }
    const wait = started.length >= MAX_PER_MINUTE ? started[0] + MINUTE - now : MINUTE;
    await new Promise<void>((resolve) => {
      waiters.add(resolve);
      setTimeout(resolve, wait);
      signal.addEventListener('abort', () => resolve(), { once: true });
    });
  }
}

async function readFacts(vault: Address, signal: AbortSignal): Promise<VaultFacts> {
  await acquire(signal);
  try {
    const details = await getInfoClient().vaultDetails({ vaultAddress: vault }, signal);
    return {
      followers: details.followers.length,
      followersCapped: details.followers.length >= FOLLOWERS_CAP,
      leaderShare: details.leaderFraction,
      leaderFee: details.leaderCommission,
    };
  } catch (error) {
    // Most likely the rate limit: stop asking for a minute; whatever is queued fails fast and shows no details.
    if (!signal.aborted) pausedUntil = Date.now() + MINUTE;
    throw error;
  } finally {
    active--;
    wake();
  }
}

const combine = (results: UseQueryResult<VaultFacts>[]) => ({
  facts: results.map((result) => result.data),
  settled: results.every((result) => result.status !== 'pending'),
});

/**
 * Followers, leader share and fee of a few Hyperliquid vaults (the top of the list), a vaultDetails call each, paced
 * well under Hyperliquid's rate limit. A vault moving out of the list cancels its queued call. `facts` is in the order
 * of `vaults`; `settled` once every call has answered or failed.
 */
export function useHyperliquidVaultFacts(vaults: Address[]) {
  return useQueries({
    queries: vaults.map((vault) => ({
      queryKey: ['hyperliquid-vault-facts', vault.toLowerCase()],
      staleTime: 5 * MINUTE,
      gcTime: 15 * MINUTE,
      retry: false,
      refetchOnWindowFocus: false,
      queryFn: ({ signal }: { signal: AbortSignal }) => readFacts(vault, signal),
    })),
    combine,
  });
}
