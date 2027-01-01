'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { Address } from 'viem';
import { useConfig } from 'wagmi';
import { getPublicClient, readContract } from 'wagmi/actions';

import { chain } from '@/lib/config/network';
import { OpenVault } from '@/lib/contracts';
import type { useTraderKey } from '@/lib/hooks/useTraderKey';
import type { CoreOrderView } from '@/lib/types/core';
import { isPerpAsset } from '@/lib/types/market';
import {
  readTracked,
  secondsUntilRelease,
  sortTracked,
  writeTracked,
  type TrackedOrder,
} from '@/lib/vaults/restingOrders';

/** An order the vault still counts and this browser will release: when it frees (this computer's clock, ms). */
export type CountedOrder = TrackedOrder & { freesAt: number | null; inBook: boolean };

/** How often the book's changes are not needed to look again: a pending release is checked at least this often. */
const RECHECK_MS = 5_000;

/**
 * Strict vault, the leader's browser: releases the resting opening orders this browser placed once they have left the
 * book or were cancelled. The contract releases only past its floors (PRUNE_FLOOR_BLOCKS blocks and
 * CANCEL_RELEASE_SECONDS after `cloidPlaced`), so a release is sent when they have passed: with the trading key, no
 * wallet prompt; without it the terminal offers Release (`releaseNow`). A perp order the contract no longer counts
 * (`restingOpenOf` is 0) is just forgotten. Returns what is still counted, with when each frees, for the terminal.
 */
export function useReleaseRestingOrders(
  vault: Address,
  openOrders: CoreOrderView[] | undefined,
  traderKey: ReturnType<typeof useTraderKey>,
  enabled: boolean,
  cancelByWallet?: (asset: number, cloid: bigint) => Promise<boolean>,
) {
  const config = useConfig();
  const running = useRef(false);
  const [counted, setCounted] = useState<CountedOrder[]>([]);
  const [tick, setTick] = useState(0);

  const release = useCallback(
    async (order: TrackedOrder, send: (asset: number, cloid: bigint) => Promise<boolean>) => {
      if (await send(order.asset, BigInt(order.cloid))) {
        writeTracked(
          vault,
          readTracked(vault).filter((o) => o.cloid !== order.cloid),
        );
        setTick((n) => n + 1);
      }
    },
    [vault],
  );

  useEffect(() => {
    if (!enabled || !openOrders || running.current) return;
    const open = new Set(openOrders.flatMap((o) => (o.cloid ? [BigInt(o.cloid).toString()] : [])));
    const { keep, release: due } = sortTracked(readTracked(vault), open, Date.now());
    writeTracked(vault, [...keep, ...due]);
    running.current = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    void (async () => {
      const shown: CountedOrder[] = keep.map((o) => ({ ...o, freesAt: null, inBook: true }));
      const forget = new Set<string>();
      let next = Infinity;
      try {
        const block = due.length ? await getPublicClient(config, { chainId: chain.id })?.getBlock() : undefined;
        for (const order of due) {
          const cloid = BigInt(order.cloid);
          try {
            if (isPerpAsset(order.asset)) {
              const notional = await readContract(config, {
                address: vault,
                abi: OpenVault.restingOpenOf,
                functionName: 'restingOpenOf',
                args: [cloid],
                chainId: chain.id,
              });
              if (notional === 0n) {
                forget.add(order.cloid);
                continue;
              }
            }
            const [placedBlock, placedTime] = await readContract(config, {
              address: vault,
              abi: OpenVault.cloidPlaced,
              functionName: 'cloidPlaced',
              args: [cloid],
              chainId: chain.id,
            });
            const wait =
              block && placedBlock > 0n
                ? secondsUntilRelease(
                    { blockNumber: Number(placedBlock), timestamp: Number(placedTime) },
                    { blockNumber: Number(block.number), timestamp: Number(block.timestamp) },
                  )
                : 0;
            if (wait === 0 && traderKey.active) {
              await traderKey.send('cancelOrder', [order.asset, cloid]);
              // A spot buy's count is not readable (no view of it): the cancel past the floors released it.
              forget.add(order.cloid);
              continue;
            }
            shown.push({ ...order, freesAt: Date.now() + wait * 1000, inBook: open.has(order.cloid) });
            if (wait > 0) next = Math.min(next, wait * 1000 + 500);
          } catch {
            shown.push({ ...order, freesAt: null, inBook: open.has(order.cloid) });
            next = Math.min(next, RECHECK_MS);
          }
        }
      } finally {
        if (forget.size)
          writeTracked(
            vault,
            readTracked(vault).filter((o) => !forget.has(o.cloid)),
          );
        setCounted(shown.filter((o) => !forget.has(o.cloid)));
        running.current = false;
        if (Number.isFinite(next)) timer = setTimeout(() => setTick((n) => n + 1), next);
      }
    })();
    return () => clearTimeout(timer);
  }, [config, enabled, openOrders, traderKey, vault, tick]);

  return {
    counted,
    /** Look again now (after a cancel was sent). */
    refresh: () => setTick((n) => n + 1),
    /** Without the trading key: release one order past its floors with a wallet transaction. */
    releaseNow: cancelByWallet ? (order: TrackedOrder) => release(order, cancelByWallet) : undefined,
  };
}
