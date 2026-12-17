'use client';

import { useEffect, useRef } from 'react';
import type { Address } from 'viem';
import { useConfig } from 'wagmi';
import { readContract } from 'wagmi/actions';

import { chain } from '@/lib/config/network';
import { openVaultAbi } from '@/lib/contracts';
import type { useTraderKey } from '@/lib/hooks/useTraderKey';
import type { CoreOrderView } from '@/lib/types/core';
import { readTracked, sortTracked, writeTracked } from '@/lib/vaults/restingOrders';

/**
 * Strict vault, leader with an active trading key: once a resting opening order this browser placed has left the book
 * (filled or cancelled), sends `cancelOrder` for it with the trading key, no wallet prompt, so it stops counting
 * against the vault's 3x exposure cap. Orders the contract no longer counts are just forgotten.
 */
export function useReleaseRestingOrders(
  vault: Address,
  openOrders: CoreOrderView[] | undefined,
  traderKey: ReturnType<typeof useTraderKey>,
  enabled: boolean,
) {
  const config = useConfig();
  const running = useRef(false);

  useEffect(() => {
    if (!enabled || !openOrders || running.current) return;
    const open = new Set(openOrders.flatMap((o) => (o.cloid ? [BigInt(o.cloid).toString()] : [])));
    const { keep, release } = sortTracked(readTracked(vault), open, Date.now());
    writeTracked(vault, [...keep, ...release]);
    if (release.length === 0) return;
    running.current = true;
    void (async () => {
      const released = new Set<string>();
      for (const order of release) {
        try {
          const counted = await readContract(config, {
            address: vault,
            abi: openVaultAbi,
            functionName: 'restingOpenOf',
            args: [BigInt(order.cloid)],
            chainId: chain.id,
          });
          if (counted === 0n) {
            released.add(order.cloid);
          } else if (traderKey.active) {
            await traderKey.send('cancelOrder', [order.asset, BigInt(order.cloid)]);
            released.add(order.cloid);
          }
        } catch {
          // Tried again on the next update of the book.
        }
      }
      writeTracked(
        vault,
        readTracked(vault).filter((o) => !released.has(o.cloid)),
      );
      running.current = false;
    })();
  }, [config, enabled, openOrders, traderKey, vault]);
}
