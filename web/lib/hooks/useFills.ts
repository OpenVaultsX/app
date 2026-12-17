'use client';

import { HL_MAKER_FEE_PCT, HL_SPOT_TAKER_FEE_PCT, HL_TAKER_FEE_PCT } from '@/lib/vaults/math';
import { useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { parseAbiItem, type Address, type PublicClient } from 'viem';
import { usePublicClient } from 'wagmi';

import { chain, deployment, isLocal } from '@/lib/config/network';
import { localCoreAbi } from '@/lib/contracts';
import { getInfoClient, getSubscriptionClient } from '@/lib/hyperliquid/clients';
import { openCoins, replayFills, type RawFill } from '@/lib/terminal/replayFills';
import type { Market } from '@/lib/types/market';

/** Hyperliquid's base-tier perp fees, in percent of notional (the devnet charges the same). */

export type Fill = {
  /** Milliseconds; null where unknown. */
  time: number | null;
  coin: string;
  side: 'B' | 'A';
  px: number;
  sz: number;
  /** As Hyperliquid writes it: Open Long, Close Short, Long > Short; liquidations start with "Liquidation". */
  dir: string;
  /** Fee paid, USD; null where unknown. */
  fee: number | null;
  /** Realized PnL of a closing fill, USD (before the fee); null where unknown. */
  closedPnl: number | null;
  liquidation: boolean;
  /** Hyperliquid transaction hash, for the explorer link; null on the devnet. */
  hash: string | null;
};

type HlFill = Awaited<ReturnType<ReturnType<typeof getInfoClient>['userFills']>>[number];
const toFill = (f: HlFill): Fill => ({
  time: f.time,
  coin: f.coin,
  side: f.side,
  px: Number(f.px),
  sz: Number(f.sz),
  dir: f.liquidation ? `Liquidation: ${f.dir}` : f.dir,
  fee: Number(f.fee),
  closedPnl: Number(f.closedPnl),
  liquidation: Boolean(f.liquidation),
  hash: f.hash,
});

const FILLED = parseAbiItem(
  'event OrderFilled(address indexed account, uint32 indexed asset, bool isBuy, int64 sizeDelta, uint64 px)',
);
const LIQUIDATED = parseAbiItem('event Liquidated(address indexed account)');
const MAX_FILLS = 100;
/** Block timestamps and liquidation marks never change: read each once. */
const blockTimes = new Map<bigint, number>();
const marks = new Map<string, number>();

/** The vault account's latest trades, newest first: Hyperliquid's userFills, or the simulator's fill events. */
export function useFills(vault: Address, markets: Market[] | undefined, live = false) {
  const local = isLocal && !live;
  const client = usePublicClient({ chainId: chain.id });
  const queryClient = useQueryClient();
  const queryKey = ['fills', vault, local, markets?.length ?? 0];

  // Hyperliquid: new fills arrive on the account's WebSocket stream and go on top of the list at once.
  useEffect(() => {
    if (local) return;
    let cancelled = false;
    let stop: (() => Promise<void>) | undefined;
    getSubscriptionClient()
      .userFills({ user: vault }, (event) => {
        if (event.isSnapshot) return;
        queryClient.setQueriesData<Fill[]>({ queryKey: ['fills', vault, false] }, (current) =>
          [...event.fills.map(toFill), ...(current ?? [])].slice(0, MAX_FILLS),
        );
      })
      .then((sub) => (cancelled ? void sub.unsubscribe() : (stop = () => sub.unsubscribe())))
      .catch(() => undefined);
    return () => {
      cancelled = true;
      void stop?.();
    };
  }, [vault, local, queryClient]);

  return useQuery({
    queryKey,
    enabled: local ? Boolean(client && deployment?.localCore && markets?.length) : true,
    refetchInterval: local ? 2_000 : 60_000,
    queryFn: async (): Promise<Fill[]> => {
      if (!local) {
        const fills = await getInfoClient().userFills({ user: vault });
        return fills.slice(0, MAX_FILLS).map(toFill);
      }
      return readLocalFills(client!, vault, markets ?? []);
    },
  });
}

/**
 * The devnet: the simulator's whole fill and liquidation log for the account, replayed into what Hyperliquid's
 * userFills reports. Times move from the devnet's clock (it runs behind, see useNow) to real time, so the marks land
 * on the right candles of Hyperliquid's chart.
 */
async function readLocalFills(client: PublicClient, vault: Address, markets: Market[]): Promise<Fill[]> {
  const core = deployment!.localCore!;
  const byAsset = new Map(markets.map((m) => [m.asset, m]));
  const latest = await client.getBlock();
  const offsetMs = Number(latest.timestamp) * 1000 - Date.now();
  const range = { fromBlock: BigInt(deployment!.startBlock ?? 0), toBlock: latest.number };
  const [filled, liquidated] = await Promise.all([
    client.getLogs({ address: core, event: FILLED, args: { account: vault }, ...range }),
    client.getLogs({ address: core, event: LIQUIDATED, args: { account: vault }, ...range }),
  ]);
  const logs = [...filled, ...liquidated].sort((a, b) =>
    a.blockNumber === b.blockNumber ? a.logIndex - b.logIndex : a.blockNumber < b.blockNumber ? -1 : 1,
  );

  const raw: RawFill[] = [];
  const blockOf = new Map<string, bigint>();
  for (const log of logs) {
    const key = `${log.transactionHash}-${log.logIndex}`;
    blockOf.set(key, log.blockNumber);
    if (log.eventName === 'Liquidated') {
      // Every open position closes at its mark in the same transaction that moved the prices.
      for (const coin of openCoins(raw)) {
        const market = markets.find((m) => m.coin === coin);
        if (!market) continue;
        const markKey = `${log.blockNumber}-${market.asset}`;
        if (!marks.has(markKey)) {
          const perp = await client.readContract({
            address: core,
            abi: localCoreAbi,
            functionName: 'perps',
            args: [market.asset],
            blockNumber: log.blockNumber,
          });
          marks.set(markKey, Number(perp[3]) / 10 ** (6 - market.szDecimals));
        }
        raw.push({ kind: 'liquidation', key: `${key}-${coin}`, coin, px: marks.get(markKey)! });
        blockOf.set(`${key}-${coin}`, log.blockNumber);
      }
      continue;
    }
    const market = byAsset.get(Number(log.args.asset));
    // A resting order's fill is followed by a zero-size marker in the same transaction: that fill was a maker fill.
    if (!market || log.args.sizeDelta === 0n) continue;
    const maker = filled.some(
      (other) =>
        other.transactionHash === log.transactionHash &&
        other.logIndex > log.logIndex &&
        other.args.sizeDelta === 0n &&
        other.args.asset === log.args.asset,
    );
    // Spot fills log an unsigned size ×1e8 and the pair's raw price (8 − szDecimals decimals), as LocalCore keeps them.
    if (market.kind === 'spot') {
      const size = Number(log.args.sizeDelta) / 1e8;
      raw.push({
        kind: 'fill',
        key,
        coin: market.coin,
        delta: log.args.isBuy ? size : -size,
        px: Number(log.args.px) / 10 ** (8 - market.szDecimals),
        maker,
        feePct: HL_SPOT_TAKER_FEE_PCT,
      });
      continue;
    }
    raw.push({
      kind: 'fill',
      key,
      coin: market.coin,
      delta: Number(log.args.sizeDelta) / 10 ** market.szDecimals,
      px: Number(log.args.px) / 10 ** (6 - market.szDecimals),
      maker,
    });
  }

  const recent = replayFills(raw, HL_TAKER_FEE_PCT, HL_MAKER_FEE_PCT).slice(0, MAX_FILLS);
  const blocks = [...new Set(recent.map((f) => blockOf.get(f.key)!))].filter((n) => !blockTimes.has(n));
  await Promise.all(
    blocks.map(async (n) => blockTimes.set(n, Number((await client.getBlock({ blockNumber: n })).timestamp) * 1000)),
  );
  return recent.map(({ key, ...fill }) => {
    const time = blockTimes.get(blockOf.get(key)!);
    return { ...fill, time: time === undefined ? null : time - offsetMs, hash: null };
  });
}
