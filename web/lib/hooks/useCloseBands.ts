'use client';

import { useCallback } from 'react';
import { useReadContracts } from 'wagmi';

import { deployment } from '@/lib/config/network';
import { vaultFactoryAbi } from '@/lib/contracts';
import { usePlatformTunables } from '@/lib/hooks/usePlatformTunables';

/**
 * Each market's closing band (VaultFactory.closeBps, bps): the price band of the closing rounds' orders on it and the
 * slippage part of a withdrawal's charge on its share of it; the platform's default for a market the owner has not
 * set one for. Returns `bandOf(asset)`, which answers the default until the reads land (and for a market the page
 * cannot name), and whether every listed market was read.
 */
export function useCloseBands(assets: readonly number[]) {
  const tunables = usePlatformTunables();
  const reads = useReadContracts({
    contracts: assets.map(
      (asset) =>
        ({ address: deployment?.factory, abi: vaultFactoryAbi, functionName: 'closeBps', args: [asset] }) as const,
    ),
    query: { enabled: Boolean(deployment?.factory) && assets.length > 0, staleTime: 60_000 },
  });
  const fallback = tunables?.closeBps ?? 0;
  const bandOf = useCallback(
    (asset: number | undefined) => {
      if (asset === undefined) return fallback;
      const i = assets.indexOf(asset);
      const read = i >= 0 ? reads.data?.[i] : undefined;
      return read?.status === 'success' ? Number(read.result) : fallback;
    },
    [assets, reads.data, fallback],
  );
  const ready =
    Boolean(tunables) && (assets.length === 0 || (reads.data?.every((r) => r.status === 'success') ?? false));
  return { bandOf, ready, defaultBps: fallback };
}
