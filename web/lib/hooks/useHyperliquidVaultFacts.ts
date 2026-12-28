'use client';

import { useQueries, type UseQueryResult } from '@tanstack/react-query';
import type { Address } from 'viem';

import { getInfoClient } from '@/lib/hyperliquid/clients';
import { hyperliquidDetailFigures, type HyperliquidDetailFigures } from '@/lib/vaults/adapters/hyperliquid';

/** What the vault list shows about a native Hyperliquid vault beyond the stats file (the adapter's figures). */
export type VaultFacts = HyperliquidDetailFigures;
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
    return hyperliquidDetailFigures(await getInfoClient().vaultDetails({ vaultAddress: vault }, signal));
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
  failed: results.map((result) => result.status === 'error'),
  settled: results.every((result) => result.status !== 'pending'),
});

/**
 * The vaultDetails figures (history, followers, leader share, fee) of the Hyperliquid vaults the app shows, a call
 * each, paced well under Hyperliquid's rate limit, in the order given (the largest first). A vault moving out of the
 * list cancels its queued call. `facts` and `failed` are in the order of `vaults`; `settled` once every call has
 * answered or failed.
 */
export function useHyperliquidVaultFacts(vaults: Address[], enabled = true) {
  return useQueries({
    queries: vaults.map((vault) => ({
      queryKey: ['hyperliquid-vault-figures', vault.toLowerCase()],
      enabled,
      staleTime: 5 * MINUTE,
      gcTime: 15 * MINUTE,
      // A failed call (most likely the rate limit) pauses every call for a minute; try again after that.
      retry: 2,
      retryDelay: MINUTE + 5_000,
      refetchOnWindowFocus: false,
      queryFn: ({ signal }: { signal: AbortSignal }) => readFacts(vault, signal),
    })),
    combine,
  });
}
