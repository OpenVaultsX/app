'use client';

import { useCallback, useMemo } from 'react';
import type { ExchangeClient } from '@nktkas/hyperliquid';
import { useTranslations } from 'next-intl';
import { useAccount, useConfig } from 'wagmi';
import { readContract } from 'wagmi/actions';
import { zeroAddress, type Address } from 'viem';

import { chain, isLocal } from '@/lib/config/network';
import { openVaultAbi } from '@/lib/contracts';
import { useBuilderChoice } from '@/lib/hooks/useBuilderChoice';
import { useLocalAgentOrder } from '@/lib/hooks/useLocalAgentOrder';
import { useTermsAcceptance } from '@/lib/hooks/useTermsAcceptance';
import type { VaultDetails } from '@/lib/hooks/useVault';
import { useVaultActions } from '@/lib/hooks/useVaultActions';
import { useTraderKey } from '@/lib/hooks/useTraderKey';
import { toCoreWriterUnits } from '@/lib/hyperliquid/precision';
import { TradingMode } from '@/lib/types/vault';
import { sameAddress } from '@/lib/utils/address';
import { countsUntilReleased, freshCloid, rememberCloid, track, usedCloids } from '@/lib/vaults/restingOrders';

export type Tif = 'Gtc' | 'Ioc' | 'Alo';
export const CORE_WRITER_TIF: Record<Tif, number> = { Alo: 1, Gtc: 2, Ioc: 3 };

/** A stop or take-profit condition: the order goes to the book once the mark price reaches `px` (knowledge M2). */
export type OrderTrigger = {
  /** Trigger price, rounded to the market's rules. */
  px: string;
  /** Fires a market order (`price` is then the worst price taken) or a limit at `price`. */
  isMarket: boolean;
  tpsl: 'tp' | 'sl';
};

export type OrderRequest = {
  asset: number;
  isBuy: boolean;
  /** Price and size as Hyperliquid takes them (already rounded to the market's precision). */
  price: string;
  size: string;
  reduceOnly: boolean;
  tif: Tif;
  /** Set for stop and take-profit orders; API vaults only. */
  trigger?: OrderTrigger;
};

/**
 * How several orders in one request belong together (Hyperliquid's `grouping`): `na` independent orders;
 * `normalTpsl` an entry with TP/SL children of a fixed size; `positionTpsl` TP/SL that follow the position's size.
 */
export type OrderGrouping = 'na' | 'normalTpsl' | 'positionTpsl';

export type OrderOutcome =
  { kind: 'filled'; size: string; price: string } | { kind: 'resting' } | { kind: 'sent' } | { kind: 'sentStrict' };

export type TwapRequest = {
  asset: number;
  isBuy: boolean;
  size: string;
  reduceOnly: boolean;
  /** Running time in whole minutes, 5–1440. */
  minutes: number;
  randomize: boolean;
};

/** What this vault's route can send, and the one-line reason when it cannot. */
export type OrderCapabilities = {
  /** Stop / take-profit triggers, TP/SL on entry and for a position. */
  trigger: boolean;
  /** Several orders in one request (scale, entry with TP/SL). */
  batch: boolean;
  twap: boolean;
  /** Changing a market's leverage. */
  leverage: boolean;
  reason: string | null;
};

const randomBytes = () => crypto.getRandomValues(new Uint8Array(16));

type ExchangeOrder = Parameters<ExchangeClient['order']>[0]['orders'][number];

const toExchangeOrder = (order: OrderRequest): ExchangeOrder => ({
  a: order.asset,
  b: order.isBuy,
  p: order.price,
  s: order.size,
  r: order.reduceOnly,
  t: order.trigger
    ? { trigger: { isMarket: order.trigger.isMarket, triggerPx: order.trigger.px, tpsl: order.trigger.tpsl } }
    : { limit: { tif: order.tif } },
});

/** The first order's result as Hyperliquid reports it. */
function readOutcome(statuses: unknown[], rejected: (reason: string) => Error): OrderOutcome {
  const [result] = statuses;
  const outcome = result as
    | { filled: { totalSz: string; avgPx: string } }
    | { resting: { oid: number } }
    | { error: string }
    | string
    | undefined;
  if (outcome && typeof outcome === 'object') {
    if ('error' in outcome) throw rejected(outcome.error);
    if ('filled' in outcome) return { kind: 'filled', size: outcome.filled.totalSz, price: outcome.filled.avgPx };
    if ('resting' in outcome) return { kind: 'resting' };
  }
  return { kind: 'sent' };
}

/**
 * One way to place an order for the vault, whatever its mode: through the contract (rules on-chain), signed by the API
 * key and delivered by the devnet (local), or through Hyperliquid's exchange API. Throws with the reason on refusal.
 */
export function usePlaceOrder(
  vault: Address,
  details: VaultDetails | null | undefined,
  exchange: ExchangeClient | null,
  /** The address of the API key this browser holds (the key itself stays in storage until it signs). */
  agentAddress: Address | null,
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
  // The vault's own approved builder (the leader referrer's when eligible, else the platform's; lib/vaults/builder).
  const builderChoice = useBuilderChoice(details);
  const withBuilder = builderChoice !== null;
  const ready = strict || Boolean(exchange) || (isLocal && Boolean(agentAddress));
  const viaDevnet = !strict && isLocal && Boolean(agentAddress);

  // A public vault's orders are CoreWriter limit orders (knowledge W2: action 1 is a limit order with a tif), so no
  // trigger, TWAP or leverage action exists for it; the devnet simulates those limit orders only.
  const capabilities = useMemo<OrderCapabilities>(
    () =>
      strict
        ? { trigger: false, batch: false, twap: false, leverage: false, reason: t('strictLimitOnly') }
        : viaDevnet
          ? { trigger: false, batch: false, twap: false, leverage: true, reason: t('devnetLimitOnly') }
          : { trigger: true, batch: true, twap: true, leverage: true, reason: null },
    [strict, viaDevnet, t],
  );

  /** One order through the vault contract: a fresh client id, the rules checked on-chain. */
  const placeStrict = useCallback(
    async (order: OrderRequest): Promise<OrderOutcome> => {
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
    },
    [vault, config, isLeader, traderKey, actions, t],
  );

  /**
   * Several orders in one request, grouped as Hyperliquid takes them (an entry with its TP/SL, a scale ladder). Only
   * the exchange API takes a group: a public vault sends one contract order per request and the devnet one signed
   * order, so a group of one goes through them and a larger one is refused with the reason.
   */
  const placeGroup = useCallback(
    async (orders: OrderRequest[], grouping: OrderGrouping = 'na'): Promise<OrderOutcome> => {
      if (!orders.length) throw new Error(t('failed'));
      // Every route below is a write: the signed Terms come first (throws TermsDeclinedError if declined).
      await requireAccepted();
      if (strict || viaDevnet) {
        if (orders.length > 1 || orders.some((o) => o.trigger)) throw new Error(capabilities.reason ?? t('failed'));
        const [order] = orders;
        if (strict) return placeStrict(order);
        await localOrder.place({
          asset: order.asset,
          isBuy: order.isBuy,
          limitPx: toCoreWriterUnits(order.price),
          sz: toCoreWriterUnits(order.size),
          reduceOnly: order.reduceOnly,
          tif: CORE_WRITER_TIF[order.tif],
          builder: builderChoice?.builder ?? zeroAddress,
          builderFee: BigInt(builderChoice?.fee ?? 0),
        });
        return { kind: 'sent' };
      }
      if (!exchange) throw new Error(t('noKey'));
      const response = await exchange.order({
        orders: orders.map(toExchangeOrder),
        grouping,
        ...(builderChoice ? { builder: { b: builderChoice.builder, f: builderChoice.fee } } : {}),
      });
      const statuses = response.response.data.statuses as unknown[];
      // Every order of the group is checked: one refused child (a TP on the wrong side) is a refusal.
      for (const status of statuses) {
        if (status && typeof status === 'object' && 'error' in status) {
          throw new Error(t('rejected', { reason: String((status as { error: string }).error) }));
        }
      }
      return readOutcome(statuses, (reason) => new Error(t('rejected', { reason })));
    },
    [strict, viaDevnet, capabilities.reason, placeStrict, localOrder, exchange, builderChoice, t, requireAccepted],
  );

  const place = useCallback((order: OrderRequest) => placeGroup([order], 'na'), [placeGroup]);

  /** A TWAP through the exchange API (knowledge A3: an API wallet can TWAP); not a contract action. */
  const twap = useCallback(
    async (request: TwapRequest) => {
      await requireAccepted();
      if (!capabilities.twap) throw new Error(capabilities.reason ?? t('failed'));
      if (!exchange) throw new Error(t('noKey'));
      await exchange.twapOrder({
        twap: {
          a: request.asset,
          b: request.isBuy,
          s: request.size,
          r: request.reduceOnly,
          m: request.minutes,
          t: request.randomize,
        },
      });
    },
    [capabilities, exchange, t, requireAccepted],
  );

  /** Leverage for `asset` (cross). Strict vaults cannot: no CoreWriter action sets leverage. */
  const setLeverage = useCallback(
    async (asset: number, leverage: number) => {
      await requireAccepted();
      if (isLocal && agentAddress) await localOrder.setLeverage(asset, leverage);
      else if (exchange) await exchange.updateLeverage({ asset, isCross: true, leverage });
      else throw new Error(t('noKey'));
    },
    [agentAddress, exchange, localOrder, t, requireAccepted],
  );

  return {
    place,
    placeGroup,
    twap,
    setLeverage,
    ready,
    strict,
    withBuilder,
    /** The builder fee the orders carry, tenths of a basis point (0: none). */
    builderFeeRate: builderChoice?.fee ?? 0,
    actions,
    traderKey,
    capabilities,
  };
}
