'use client';

import { useCallback } from 'react';
import type { ExchangeClient } from '@nktkas/hyperliquid';
import { useTranslations } from 'next-intl';
import { useAccount, useConfig } from 'wagmi';
import { readContract } from 'wagmi/actions';
import { zeroAddress, type Address } from 'viem';

import { builderFee, chain, isLocal } from '@/lib/config/network';
import { openVaultAbi } from '@/lib/contracts';
import { useLocalAgentOrder } from '@/lib/hooks/useLocalAgentOrder';
import { useTermsAcceptance } from '@/lib/hooks/useTermsAcceptance';
import type { VaultDetails } from '@/lib/hooks/useVault';
import { useVaultActions } from '@/lib/hooks/useVaultActions';
import { useTraderKey } from '@/lib/hooks/useTraderKey';
import type { AgentKey } from '@/lib/hyperliquid/agentKey';
import { toCoreWriterUnits } from '@/lib/hyperliquid/precision';
import { TradingMode } from '@/lib/types/vault';
import { sameAddress } from '@/lib/utils/address';
import { countsUntilReleased, freshCloid, rememberCloid, track, usedCloids } from '@/lib/vaults/restingOrders';

export type Tif = 'Gtc' | 'Ioc' | 'Alo';
export const CORE_WRITER_TIF: Record<Tif, number> = { Alo: 1, Gtc: 2, Ioc: 3 };

export type OrderRequest = {
  asset: number;
  isBuy: boolean;
  /** Price and size as Hyperliquid takes them (already rounded to the market's precision). */
  price: string;
  size: string;
  reduceOnly: boolean;
  tif: Tif;
};
export type OrderOutcome =
  { kind: 'filled'; size: string; price: string } | { kind: 'resting' } | { kind: 'sent' } | { kind: 'sentStrict' };

const randomBytes = () => crypto.getRandomValues(new Uint8Array(16));

/**
 * One way to place an order for the vault, whatever its mode: through the contract (rules on-chain), signed by the API
 * key and delivered by the devnet (local), or through Hyperliquid's exchange API. Throws with the reason on refusal.
 */
export function usePlaceOrder(
  vault: Address,
  details: VaultDetails | null | undefined,
  exchange: ExchangeClient | null,
  agentKey: AgentKey | null,
) {
  const t = useTranslations('OrderForm');
  const config = useConfig();
  const actions = useVaultActions(vault);
  const localOrder = useLocalAgentOrder(vault);
  const { requireAccepted } = useTermsAcceptance();
  const strict = details?.state.mode === TradingMode.Strict;
  const { address: user } = useAccount();
  const isLeader = sameAddress(user, details?.state.leader);
  // Strict mode's trading key, set once with Enable trading; orders then go without a wallet prompt.
  const traderKey = useTraderKey(vault, strict && isLeader);
  const builder = details?.builder ?? zeroAddress;
  const withBuilder = builder !== zeroAddress && builderFee > 0;
  const ready = strict || Boolean(exchange) || (isLocal && Boolean(agentKey));

  const place = useCallback(
    async (order: OrderRequest): Promise<OrderOutcome> => {
      // Every route below is a write: the signed Terms come first (throws TermsDeclinedError if declined).
      await requireAccepted();
      if (strict) {
        // A client id is used once (the contract refuses one it has seen: `cloidPlaced`): 128 random bits, never one
        // this browser sent before, checked against the chain as well.
        let cloid = freshCloid(usedCloids(vault), randomBytes);
        for (;;) {
          const [placedBlock] = await readContract(config, {
            address: vault,
            abi: openVaultAbi,
            functionName: 'cloidPlaced',
            args: [cloid],
            chainId: chain.id,
          });
          if (placedBlock === 0n) break;
          rememberCloid(vault, cloid);
          cloid = freshCloid(usedCloids(vault), randomBytes);
        }
        rememberCloid(vault, cloid);
        const strictOrder = {
          asset: order.asset,
          isBuy: order.isBuy,
          limitPx: toCoreWriterUnits(order.price),
          sz: toCoreWriterUnits(order.size),
          reduceOnly: order.reduceOnly,
          tif: CORE_WRITER_TIF[order.tif],
          cloid,
        };
        // A resting opening order (or spot buy) stays counted until released (useReleaseRestingOrders).
        const remember = () => {
          if (countsUntilReleased(order.asset, order.reduceOnly, order.tif, order.isBuy)) {
            track(vault, order.asset, strictOrder.cloid, Date.now());
          }
        };
        if (isLeader && traderKey.active) {
          const o = strictOrder;
          await traderKey.send('placeOrder', [o.asset, o.isBuy, o.limitPx, o.sz, o.reduceOnly, o.tif, o.cloid]);
          remember();
          return { kind: 'sentStrict' };
        }
        const receipt = await actions.placeOrder(strictOrder);
        if (!receipt) throw new Error(actions.lastError() ?? t('failed'));
        remember();
        return { kind: 'sentStrict' };
      }
      if (isLocal && agentKey) {
        await localOrder.place(agentKey, {
          asset: order.asset,
          isBuy: order.isBuy,
          limitPx: toCoreWriterUnits(order.price),
          sz: toCoreWriterUnits(order.size),
          reduceOnly: order.reduceOnly,
          tif: CORE_WRITER_TIF[order.tif],
          builder: withBuilder ? builder : zeroAddress,
          builderFee: withBuilder ? BigInt(builderFee) : 0n,
        });
        return { kind: 'sent' };
      }
      if (!exchange) throw new Error(t('noKey'));
      const response = await exchange.order({
        orders: [
          {
            a: order.asset,
            b: order.isBuy,
            p: order.price,
            s: order.size,
            r: order.reduceOnly,
            t: { limit: { tif: order.tif } },
          },
        ],
        grouping: 'na',
        ...(withBuilder ? { builder: { b: builder, f: builderFee } } : {}),
      });
      const [result] = response.response.data.statuses as unknown[];
      const outcome = result as
        | { filled: { totalSz: string; avgPx: string } }
        | { resting: { oid: number } }
        | { error: string }
        | string
        | undefined;
      if (outcome && typeof outcome === 'object') {
        if ('error' in outcome) throw new Error(t('rejected', { reason: outcome.error }));
        if ('filled' in outcome) return { kind: 'filled', size: outcome.filled.totalSz, price: outcome.filled.avgPx };
        if ('resting' in outcome) return { kind: 'resting' };
      }
      return { kind: 'sent' };
    },
    [
      strict,
      isLeader,
      actions,
      traderKey,
      agentKey,
      localOrder,
      exchange,
      withBuilder,
      builder,
      t,
      requireAccepted,
      vault,
      config,
    ],
  );

  /** Leverage for `asset` (cross). Strict vaults cannot: no CoreWriter action sets leverage. */
  const setLeverage = useCallback(
    async (asset: number, leverage: number) => {
      await requireAccepted();
      if (isLocal && agentKey) await localOrder.setLeverage(agentKey, asset, leverage);
      else if (exchange) await exchange.updateLeverage({ asset, isCross: true, leverage });
      else throw new Error(t('noKey'));
    },
    [agentKey, exchange, localOrder, t, requireAccepted],
  );

  return { place, setLeverage, ready, strict, withBuilder, actions, traderKey };
}
