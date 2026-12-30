'use client';

import { useQuery } from '@tanstack/react-query';
import type { Address } from 'viem';
import { useReadContract } from 'wagmi';

import { chain } from '@/lib/config/network';
import { openVaultAbi } from '@/lib/contracts';
import { getInfoClient } from '@/lib/hyperliquid/clients';
import type { CoreAccountView } from '@/lib/types/core';
import { hip3DexOf, hip3IndexOf, isMainPerpAsset, type Market } from '@/lib/types/market';
import {
  autoBand,
  perpReference,
  perpSlice,
  spotSlice,
  walkImpact,
  type AutoBand,
  type CloseLeg,
  type Impact,
} from '@/lib/vaults/autoSlippage';

import { usePerpDexs } from './useVaultLists';

type Ctx = { markPx: number; oraclePx: number };

/**
 * The "Auto" band for a withdrawal of `burned` shares: the closes it would send, sized as the contract sizes them
 * (lib/vaults/autoSlippage), each walked through its book from Hyperliquid's info API (`l2Book`) against the
 * contract's reference price (mark and oracle from `metaAndAssetCtxs`, per dex), then `autoBand` over the impacts.
 * Read again every few seconds while the ticket is open; undefined until the first read, and when there is nothing
 * to size it on (no account, no market list).
 */
export function useAutoSlippage(input: {
  vault: Address;
  core: CoreAccountView | undefined;
  markets: readonly Market[] | undefined;
  burned: bigint;
  supply: bigint;
  /** An API vault: the perp asset ids the withdrawal lists (the others are not closed); null for a public vault. */
  perpAssets: readonly number[] | null;
  enabled: boolean;
}) {
  const { vault, core, markets, burned, supply, perpAssets } = input;
  const lists = useReadContract({
    address: vault,
    abi: openVaultAbi,
    functionName: 'lists',
    chainId: chain.id,
    query: { enabled: input.enabled, staleTime: 30_000 },
  });
  const dexes = usePerpDexs();
  const spots = lists.data?.[2];
  const sizes = (core?.positions ?? []).map((p) => `${p.coin}:${p.size}`).join(',');
  const balances = (core?.spot ?? []).map((b) => `${b.coin}:${b.total}`).join(',');

  return useQuery({
    queryKey: [
      'auto-slippage',
      vault,
      burned.toString(),
      supply.toString(),
      sizes,
      balances,
      perpAssets?.join(',') ?? 'all',
      spots?.length ?? -1,
    ],
    enabled: input.enabled && burned > 0n && supply > 0n && Boolean(core && markets && (spots || lists.isError)),
    staleTime: 5_000,
    refetchInterval: 10_000,
    retry: false,
    queryFn: async (): Promise<AutoBand> => {
      const info = getInfoClient();
      // Mark and oracle per perp, by dex (main: ""), read once per dex this withdrawal touches.
      const ctxs = new Map<string, Promise<Map<string, Ctx>>>();
      const ctxsOf = (dex: string) => {
        let read = ctxs.get(dex);
        if (!read) {
          read = info
            .metaAndAssetCtxs(dex ? { dex } : undefined)
            .then(
              ([meta, rows]) =>
                new Map(
                  meta.universe.map((asset, i) => [
                    asset.name,
                    { markPx: Number(rows[i]?.markPx ?? 0), oraclePx: Number(rows[i]?.oraclePx ?? 0) },
                  ]),
                ),
            );
          ctxs.set(dex, read);
        }
        return read;
      };
      const legs: CloseLeg[] = [];
      for (const position of core!.positions) {
        const market = markets!.find((m) => m.kind === 'perp' && m.coin === position.coin);
        if (!market || position.size === 0) continue;
        if (perpAssets && !perpAssets.includes(market.asset)) continue;
        const ctx = (await ctxsOf(position.dex ?? '')).get(position.coin);
        if (!ctx) continue;
        const reference = perpReference(position.size > 0, ctx.markPx, ctx.oraclePx);
        const size = perpSlice({ size: position.size, szDecimals: market.szDecimals, burned, supply, reference });
        if (size > 0) legs.push({ key: position.coin, side: position.size > 0 ? 'sell' : 'buy', size, reference });
      }
      for (const spot of spots ?? []) {
        const market = markets!.find((m) => m.kind === 'spot' && m.token === Number(spot.token));
        const balance = market && core!.spot.find((b) => b.coin === market.label.split('/')[0]);
        if (!market || !balance || spot.oracle === 0) continue;
        // The paired perp's oracle (asset id + 1): on the main dex by index, on a HIP-3 dex by that dex's meta.
        const perp = spot.oracle - 1;
        const dex = isMainPerpAsset(perp) ? '' : (dexes.data?.[hip3DexOf(perp)]?.name ?? '');
        const index = isMainPerpAsset(perp) ? perp : hip3IndexOf(perp);
        const rows = await ctxsOf(dex);
        const name = [...rows.keys()][index];
        const reference = name ? (rows.get(name)?.oraclePx ?? 0) : 0;
        const size = spotSlice({
          total: balance.total,
          szDecimals: spot.szDecimals,
          weiDecimals: spot.weiDecimals,
          burned,
          supply,
          reference,
        });
        if (size > 0) legs.push({ key: market.coin, side: 'sell', size, reference });
      }
      const impacts = await Promise.all(
        legs.map(async (leg): Promise<Impact | null> => {
          try {
            const book = await info.l2Book({ coin: leg.key });
            if (!book) return null;
            const side = book.levels[leg.side === 'sell' ? 0 : 1];
            return walkImpact(
              leg,
              side.map((level) => ({ px: Number(level.px), sz: Number(level.sz) })),
            );
          } catch {
            return null;
          }
        }),
      );
      return autoBand(impacts);
    },
  });
}
