'use client';

import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { usePublicClient } from 'wagmi';

import { chain } from '@/lib/config/network';

/**
 * Current unix time in seconds on the chain's clock, updated every `intervalMs`. The chain's latest block sets the
 * offset from this computer's clock (the demo devnet runs a day behind, to replay a month of history), so ages and
 * deadlines match what the contracts see.
 */
/** This computer's unix time in seconds, updated every `intervalMs`: for ages of things this browser did itself
 *  (a fetch, a click), which the chain's clock has nothing to do with. */
export function useWallClock(intervalMs = 1_000): number {
  const [wall, setWall] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const id = setInterval(() => setWall(Math.floor(Date.now() / 1000)), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return wall;
}

export function useNow(intervalMs = 1_000): number {
  const client = usePublicClient({ chainId: chain.id });
  const offset = useQuery({
    queryKey: ['chain-clock-offset', chain.id],
    enabled: Boolean(client),
    staleTime: 60_000,
    queryFn: async () => {
      const block = await client!.getBlock();
      return Number(block.timestamp) - Math.floor(Date.now() / 1000);
    },
  });
  const wall = useWallClock(intervalMs);
  return wall + (offset.data ?? 0);
}
