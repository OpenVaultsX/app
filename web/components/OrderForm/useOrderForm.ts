'use client';

import { useEffect, useState } from 'react';
import type { ExchangeClient } from '@nktkas/hyperliquid';
import type { Address } from 'viem';
import { useReadContract } from 'wagmi';

import { OpenVault } from '@/lib/contracts';
import { useAssetLeverage } from '@/lib/hooks/useAssetLeverage';
import { usePlaceOrder, type OrderRequest, type Tif } from '@/lib/hooks/usePlaceOrder';
import type { VaultContract } from '@/lib/vaults/contract';
import { formatPrice, marketPrice } from '@/lib/hyperliquid/precision';
import { useSteady } from '@/lib/terminal/useSteady';
import type { CoreAccountView } from '@/lib/types/core';
import type { Market, SizeUnit } from '@/lib/types/market';

import type { TicketRequest } from './OrderActions';
import type { ScaleFields, TwapFields } from './OrderFields';
import { EMPTY_TPSL, readTpsl, type TpslState } from './TpslFields';
import {
  clampTwapMinutes,
  convertSize,
  fillsAtMarket,
  isTriggerType,
  MIN_ORDER_USD,
  PRO_TYPES,
  quoteOrder,
  scaleOrders,
  sizeAtPct,
  tpslOf,
  tpslOnRightSide,
  TRIGGER_MARKET_SLIPPAGE,
  TWAP_MINUTES,
  type OrderType,
} from './orderMath';

/** How often the figures the ticket checks against (mid, re-marked margin) may move, so they do not re-run on
 *  every stream tick while the leader types. */
const STEADY_MS = 400;

type Args = {
  vault: Address;
  details: VaultContract;
  market: Market;
  mid: number | null;
  pickedPrice: { price: number; nonce: number } | null;
  exchange: ExchangeClient | null;
  isLeader: boolean;
  account: CoreAccountView | undefined;
};

type TicketInput = {
  market: Market;
  type: OrderType;
  isBuy: boolean;
  q: Pick<ReturnType<typeof quoteOrder>, 'sizeText' | 'limitPrice' | 'triggerPx'>;
  reduceOnly: boolean;
  tif: Tif;
  rungs: { price: string; size: string }[];
  twapMinutes: number;
  twap: TwapFields;
  tpslOn: boolean;
  tpslAllowed: boolean;
  legs: { tp: number | null; sl: number | null };
};

/**
 * What a ticket that may be sent sends: a TWAP, a scale ladder, or the order with its TP/SL legs (reduce-only market
 * triggers of the order's size, on the other side) grouped with it.
 */
export function ticketRequest({
  market,
  type,
  isBuy,
  q,
  reduceOnly,
  tif,
  rungs,
  twapMinutes,
  twap,
  tpslOn,
  tpslAllowed,
  legs,
}: TicketInput): TicketRequest {
  const asset = market.asset;
  if (type === 'twap') {
    return {
      kind: 'twap',
      twap: {
        asset,
        isBuy,
        size: q.sizeText,
        reduceOnly,
        minutes: clampTwapMinutes(twapMinutes),
        randomize: twap.randomize,
      },
    };
  }
  if (type === 'scale') {
    return {
      kind: 'orders',
      orders: rungs.map((r) => ({ asset, isBuy, price: r.price, size: r.size, reduceOnly, tif })),
      grouping: 'na',
    };
  }
  const main: OrderRequest = {
    asset,
    isBuy,
    price: q.limitPrice,
    size: q.sizeText,
    reduceOnly,
    tif: type === 'market' ? 'Ioc' : type === 'limit' ? tif : 'Gtc',
    ...(isTriggerType(type) ? { trigger: { px: q.triggerPx, isMarket: fillsAtMarket(type), tpsl: tpslOf(type) } } : {}),
  };
  if (!tpslOn || !tpslAllowed || (legs.tp === null && legs.sl === null)) {
    return { kind: 'orders', orders: [main], grouping: 'na' };
  }
  const leg = (kind: 'tp' | 'sl', px: number): OrderRequest => ({
    asset,
    isBuy: !isBuy,
    price: marketPrice(px, !isBuy, TRIGGER_MARKET_SLIPPAGE, market.szDecimals, market.kind),
    size: q.sizeText,
    reduceOnly: true,
    tif: 'Gtc',
    trigger: { px: formatPrice(px, market.szDecimals, market.kind), isMarket: true, tpsl: kind },
  });
  return {
    kind: 'orders',
    orders: [
      main,
      ...(legs.tp !== null ? [leg('tp', legs.tp)] : []),
      ...(legs.sl !== null ? [leg('sl', legs.sl)] : []),
    ],
    grouping: 'normalTpsl',
  };
}

export type Status = { tone: 'ok' | 'error'; text: string } | null;

/**
 * The order ticket's state: every field, the quote they make (orderMath), whether it may be sent and the request it
 * sends. The view lays the fields out; OrderActions sends the request.
 */
export function useOrderForm({
  vault,
  details,
  market,
  mid: liveMid,
  pickedPrice,
  exchange,
  isLeader,
  account: liveAccount,
}: Args) {
  const orders = usePlaceOrder(vault, details, exchange);
  const { actions, strict, withBuilder, capabilities } = orders;
  const mid = useSteady(liveMid, STEADY_MS);
  const account = useSteady(liveAccount, STEADY_MS);
  const [side, setSide] = useState<'buy' | 'sell'>('buy');
  const [type, setType] = useState<OrderType>('market');
  const [tif, setTif] = useState<Tif>('Gtc');
  const [price, setPrice] = useState('');
  const [triggerPrice, setTriggerPrice] = useState('');
  const [size, setSize] = useState('');
  // The slider position the leader chose last: shown as long as the size it set stands, so a price tick that moves
  // the size's share of what is available does not move the slider under the pointer. Typing a size lets go of it.
  const [pctHold, setPctHold] = useState<number | null>(null);
  const [unit, setUnit] = useState<SizeUnit>('usd');
  const [reduceOnly, setReduceOnly] = useState(false);
  const [scale, setScale] = useState<ScaleFields>({ start: '', end: '', count: '5', skew: '1' });
  const [twap, setTwap] = useState<TwapFields>({ minutes: '30', randomize: false });
  const [tpslOn, setTpslOn] = useState(false);
  const [tpsl, setTpsl] = useState<TpslState>(EMPTY_TPSL);
  const [status, setStatus] = useState<Status>(null);

  const assetLeverage = useAssetLeverage(vault, market);
  const position = account?.positions.find((p) => p.coin === market.coin);
  const leverage = assetLeverage.data?.value ?? position?.leverage ?? null;

  const allowed = useReadContract({
    address: vault,
    abi: OpenVault.isMarket,
    functionName: 'isMarket',
    args: [market.asset],
    query: { enabled: strict },
  });

  // A price tapped in the book goes into the price field of the current type (the limit price of a limit type, the
  // trigger of a market trigger), switching a market order to a limit as Hyperliquid does.
  useEffect(() => {
    if (!pickedPrice) return;
    const text = formatPrice(pickedPrice.price, market.szDecimals, market.kind);
    setType((current) => (current === 'market' ? 'limit' : current));
    setPrice(text);
  }, [pickedPrice, market]);

  // A route that only sends limit orders (public vault) drops back to Market when the vault changes.
  useEffect(() => {
    if (!capabilities.trigger && PRO_TYPES.includes(type)) setType('market');
    if (!capabilities.trigger) setTpslOn(false);
  }, [capabilities.trigger, type]);

  const isBuy = side === 'buy';
  const lev = leverage ?? 1;
  const scaleStart = Number(scale.start);
  const scaleEnd = Number(scale.end);
  const q = quoteOrder({
    isBuy,
    type,
    // A scale ladder is sized and margined at its average price.
    price: type === 'scale' ? (scaleStart > 0 && scaleEnd > 0 ? String((scaleStart + scaleEnd) / 2) : '') : price,
    triggerPrice,
    size,
    unit,
    reduceOnly,
    mid,
    market,
    strict,
    limits: details,
    leverage: lev,
    account,
  });
  const rungs =
    type === 'scale'
      ? scaleOrders({
          start: scaleStart,
          end: scaleEnd,
          count: Number(scale.count),
          skew: Number(scale.skew),
          totalCoins: q.coins,
          szDecimals: market.szDecimals,
          kind: market.kind,
        })
      : [];
  const rungTooSmall = rungs.some((r) => Number(r.price) * Number(r.size) < MIN_ORDER_USD);
  const twapMinutes = Number(twap.minutes);
  const twapOk = twapMinutes >= TWAP_MINUTES.min && twapMinutes <= TWAP_MINUTES.max;

  // TP/SL on entry (API vaults, perps, an opening market or limit order): the legs are reduce-only trigger orders
  // of the order's size, grouped with it; the gain is counted from the order price.
  const tpslAllowed =
    capabilities.trigger && market.kind === 'perp' && (type === 'market' || type === 'limit') && !reduceOnly;
  const entryPx = type === 'limit' ? Number(q.limitPrice) : (mid ?? 0);
  const legs = readTpsl(tpsl, mid ?? 0, isBuy);
  const tpslBlocked = tpslOn && tpslAllowed && (legs.tpWrong || legs.slWrong);
  // A stop or take-profit on the wrong side of the mid fires as soon as it is placed: said, not blocked.
  const triggerPx = Number(q.triggerPx);
  const triggerFiresNow =
    isTriggerType(type) && mid !== null && triggerPx > 0 && !tpslOnRightSide(tpslOf(type), mid, triggerPx, !isBuy);

  const strictBlocked = strict && (market.kind !== 'perp' || allowed.data === false);
  const sized = Number(q.sizeText) > 0;
  const canSubmit =
    isLeader &&
    sized &&
    !details.state.emergency &&
    !strictBlocked &&
    !q.tooLarge &&
    !q.noMargin &&
    !q.outOfBand &&
    !tpslBlocked &&
    (type === 'scale'
      ? rungs.length >= 2 && !rungTooSmall
      : type === 'twap'
        ? twapOk && !q.tooSmall
        : Boolean(q.limitPrice) && !q.tooSmall && (!isTriggerType(type) || Boolean(q.triggerPx)));

  const request = canSubmit
    ? ticketRequest({ market, type, isBuy, q, reduceOnly, tif, rungs, twapMinutes, twap, tpslOn, tpslAllowed, legs })
    : null;

  const typeSize = (next: string) => {
    setSize(next);
    setPctHold(null);
  };
  const setPct = (value: number) => {
    const next = sizeAtPct(value, q.available, q.pricing, unit, market.szDecimals);
    if (next === null) return;
    setSize(next);
    setPctHold(value);
  };
  const switchUnit = (next: SizeUnit) => {
    if (next === unit) return;
    if (size && q.pricing > 0) setSize(convertSize(q.coins, q.pricing, next, market.szDecimals));
    setUnit(next);
  };
  const switchSide = (next: 'buy' | 'sell') => {
    setSide(next);
    setPctHold(null);
  };
  const coin = market.label.split(/[-/]/)[0];
  const pct = pctHold !== null && sized ? pctHold : q.pct;

  return {
    orders,
    actions,
    strict,
    withBuilder,
    capabilities,
    mid,
    leverage,
    lev,
    side,
    isBuy,
    type,
    tif,
    price,
    triggerPrice,
    size,
    unit,
    reduceOnly,
    scale,
    twap,
    tpslOn,
    tpsl,
    status,
    q,
    rungs,
    rungTooSmall,
    twapMinutes,
    twapOk,
    tpslAllowed,
    entryPx,
    triggerFiresNow,
    strictBlocked,
    sized,
    request,
    coin,
    pct,
    setPrice,
    setTriggerPrice,
    setReduceOnly,
    setTif,
    setTpslOn,
    setTpsl,
    setStatus,
    typeSize,
    setPct,
    switchUnit,
    switchSide,
    chooseType: (next: OrderType) => {
      setType(next);
      setPctHold(null);
    },
    fillMid: mid !== null ? () => setPrice(formatPrice(mid, market.szDecimals, market.kind)) : null,
    patchScale: (patch: Partial<ScaleFields>) => setScale((current) => ({ ...current, ...patch })),
    patchTwap: (patch: Partial<TwapFields>) => setTwap((current) => ({ ...current, ...patch })),
    setLeverage: async (next: number) => {
      await orders.setLeverage(market.asset, next);
      await assetLeverage.refetch();
    },
    sent: () => {
      typeSize('');
      setTpsl(EMPTY_TPSL);
    },
  };
}
