'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';

import { getInfoClient } from '@/lib/hyperliquid/clients';
import { hip3Asset, spotAsset, type Market } from '@/lib/types/market';

/** Perps of the default dex, spot pairs and HIP-3 perps (every builder dex), in Hyperliquid's own order. */
export function useMarkets() {
  const queryClient = useQueryClient();
  return useQuery({
    queryKey: ['markets'],
    staleTime: 5 * 60_000,
    queryFn: async (): Promise<Market[]> => {
      const info = getInfoClient();
      const [perpMeta, spotMeta] = await Promise.all([info.meta(), info.spotMeta()]);

      const perps: Market[] = perpMeta.universe.flatMap((asset, index) =>
        asset.isDelisted
          ? []
          : [
              {
                kind: 'perp' as const,
                asset: index,
                coin: asset.name,
                label: `${asset.name}-PERP`,
                szDecimals: asset.szDecimals,
                maxLeverage: asset.maxLeverage,
              },
            ],
      );

      const tokens = new Map(spotMeta.tokens.map((token) => [token.index, token]));
      const spots: Market[] = spotMeta.universe.flatMap((pair) => {
        const base = tokens.get(pair.tokens[0]);
        const quote = tokens.get(pair.tokens[1]);
        if (!base || !quote) return [];
        return [
          {
            kind: 'spot' as const,
            asset: spotAsset(pair.index),
            coin: pair.name,
            label: `${base.name}/${quote.name}`,
            szDecimals: base.szDecimals,
            token: base.index,
          },
        ];
      });

      // HIP-3: dex i of perpDexs (0 is the main dex) has order asset ids 100000 + i * 10000 + index (knowledge P5).
      // The same cache entry as usePerpDexs (useVaultLists), so the dex list is read once.
      const dexes = await queryClient.fetchQuery({
        queryKey: ['perp-dexs'],
        staleTime: 10 * 60_000,
        queryFn: () => info.perpDexs(),
      });
      const hip3 = (
        await Promise.all(
          dexes.map(async (dex, i) => {
            if (!dex || i === 0) return [];
            const meta = await info.meta({ dex: dex.name }).catch(() => null);
            return (meta?.universe ?? []).flatMap((asset, index) =>
              asset.isDelisted
                ? []
                : [
                    {
                      kind: 'perp' as const,
                      asset: hip3Asset(i, index),
                      coin: asset.name,
                      label: asset.name,
                      szDecimals: asset.szDecimals,
                      maxLeverage: asset.maxLeverage,
                      dex: dex.fullName || dex.name,
                    },
                  ],
            );
          }),
        )
      ).flat();
      return [...perps, ...spots, ...hip3];
    },
  });
}
