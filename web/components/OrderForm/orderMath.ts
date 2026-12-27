import { MARKET_SLIPPAGE } from '@/lib/config/constants';
import { formatPrice, formatSize, marketPrice, type MarketKind } from '@/lib/hyperliquid/precision';
import type { CoreAccountView } from '@/lib/types/core';
import type { Market, SizeUnit } from '@/lib/types/market';
import { usdcToNumber } from '@/lib/utils/format';
import { BPS, HL_TAKER_FEE_PCT } from '@/lib/vaults/math';

/**
 * Order types of the ticket. Market and limit are plain limit orders (a market order is an IOC limit near the mid).
 * The rest are Hyperliquid's "Pro" types: stop / take-profit triggers that fire a market or a limit order, a ladder
 * of limit orders (scale) and a TWAP. Only API vaults can send them: the vault contract sends limit orders only
 * (knowledge W2).
 */
export type OrderType = 'market' | 'limit' | 'stopLimit' | 'stopMarket' | 'takeLimit' | 'takeMarket' | 'scale' | 'twap';
export const PRO_TYPES: readonly OrderType[] = ['stopLimit', 'stopMarket', 'takeLimit', 'takeMarket', 'scale', 'twap'];

/** A stop or take-profit order: fires when the mark price reaches the trigger (knowledge M2). */
export const isTriggerType = (type: OrderType) => type.startsWith('stop') || type.startsWith('take');
/** Fills at the market once sent (or once triggered): priced off the reference with the slippage allowance. */
export const fillsAtMarket = (type: OrderType) => type === 'market' || type.endsWith('Market');
/** Takes a limit price typed by the user. */
export const hasLimitPrice = (type: OrderType) => type === 'limit' || type.endsWith('Limit');
/** Hyperliquid's tp / sl flag of a trigger order: take-profit types are `tp`, stops are `sl`. */
export const tpslOf = (type: OrderType): 'tp' | 'sl' => (type.startsWith('take') ? 'tp' : 'sl');

/** Smallest order Hyperliquid accepts, in USD of notional (knowledge X9). */
export const MIN_ORDER_USD = 10;

/** Room a triggered market order gets off its trigger price: a stop that fires into a fast market must still fill,
 *  so its IOC limit sits this far from the trigger (it takes the best prices available up to it). */
export const TRIGGER_MARKET_SLIPPAGE = 0.05;

/** What the order ticket holds, plus the market, vault limits and account it is checked against. */
export type OrderInput = {
  isBuy: boolean;
  type: OrderType;
  /** Limit price as typed (limit types), or the ladder's average price (scale). */
  price: string;
  /** Trigger price as typed (stop and take-profit types). */
  triggerPrice?: string;
  /** Size as typed, in coins or USD per `unit`. */
  size: string;
  unit: SizeUnit;
  reduceOnly: boolean;
  mid: number | null;
  market: Pick<Market, 'coin' | 'kind' | 'szDecimals' | 'maxLeverage'>;
  strict: boolean;
  limits: { netAssets: bigint | null; priceBandBps: number; maxOrderNotionalBps: number };
  /** Leverage the margin is counted at. */
  leverage: number;
  account: Pick<CoreAccountView, 'accountValue' | 'withdrawable' | 'positions'> | undefined;
};

/** The order as it would be sent, and the checks the form runs before sending it. */
export type OrderQuote = {
  slippage: number;
  /** Strict mode's cap on one order's notional, in USD; null when there is none. */
  strictMax: number | null;
  /** Price sent with the order, rounded to the market's rules; '' when there is none yet. */
  limitPrice: string;
  /** Trigger price sent with a stop or take-profit order, rounded; '' otherwise. */
  triggerPx: string;
  /** Price the size and slider are counted at. */
  pricing: number;
  coins: number;
  /** Size sent with the order, rounded to the market's decimals; '' when there is none. */
  sizeText: string;
  notional: number;
  freeMargin: number | null;
  /** Signed size already held in this market. */
  held: number;
  marginNeeded: number;
  noMargin: boolean;
  tooLarge: boolean;
  /** Below Hyperliquid's minimum order value. */
  tooSmall: boolean;
  outOfBand: boolean;
  /** Most the order can be worth, in USD: the slider's 100%. */
  available: number | null;
  /** The size as a share of `available`, 0–100. */
  pct: number;
  liquidation: number | null;
};

/** Share of a strict vault's price band a market order may use: the rest is room for the gap between mid and oracle. */
const BAND_USE = 0.8;

/** How far from the mid a market order's IOC limit sits: MARKET_SLIPPAGE, and for a strict vault at most BAND_USE of
 *  its price band (the contract refuses prices outside the band around the oracle). */
export const marketSlippage = (strict: boolean, priceBandBps: number) =>
  strict ? Math.min(MARKET_SLIPPAGE, (priceBandBps / Number(BPS)) * BAND_USE) : MARKET_SLIPPAGE;

/** Prices, sizes and margin for the order ticket, as the form shows and checks them. */
export function quoteOrder(input: OrderInput): OrderQuote {
  const { isBuy, type, price, size, unit, reduceOnly, mid, market, strict, limits, leverage: lev, account } = input;
  // Rules on-chain: the contract refuses orders priced outside its band around the oracle, so a market order stays
  // inside it, and caps each order's notional at a share of the vault's value.
  const band = limits.priceBandBps / Number(BPS);
  const slippage = marketSlippage(strict, limits.priceBandBps);
  const strictMax =
    strict && limits.netAssets !== null
      ? usdcToNumber(limits.netAssets) * (limits.maxOrderNotionalBps / Number(BPS))
      : null;
  const trigger = isTriggerType(type) && Number(input.triggerPrice) > 0 ? Number(input.triggerPrice) : null;
  const triggerPx = trigger !== null ? formatPrice(trigger, market.szDecimals, market.kind) : '';
  // A market order is priced off the mid; a stop/take market order off its trigger (that is where it will fill); a
  // TWAP has no price of its own and is sized at the mid.
  const reference = isTriggerType(type) ? trigger : mid;
  const limitPrice =
    type === 'twap'
      ? mid !== null
        ? formatPrice(mid, market.szDecimals, market.kind)
        : ''
      : fillsAtMarket(type)
        ? reference !== null
          ? marketPrice(
              reference,
              isBuy,
              isTriggerType(type) ? TRIGGER_MARKET_SLIPPAGE : slippage,
              market.szDecimals,
              market.kind,
            )
          : ''
        : price && formatPrice(Number(price), market.szDecimals, market.kind);
  const pricing = Number(limitPrice || mid || 0);
  const coins = unit === 'usd' ? (pricing > 0 ? Number(size) / pricing : 0) : Number(size);
  const sizeText = size && coins > 0 ? formatSize(coins, market.szDecimals) : '';
  const notional = Number(limitPrice || 0) * Number(sizeText || 0);

  // Shown as "Available to trade": free margin, as Hyperliquid shows it.
  const freeMargin = account ? account.withdrawable : null;
  const position = account?.positions.find((p) => p.coin === market.coin);
  const held = position?.size ?? 0;
  // Margin the order needs: the part that opens or adds to a position, at its limit price (a market order's includes
  // the slippage allowance), plus the taker fee. Checked here, so an order the exchange would refuse is never sent.
  const opening = reduceOnly ? 0 : Math.max(0, (isBuy ? held >= 0 : held <= 0) ? coins : coins - Math.abs(held));
  const marginNeeded =
    market.kind === 'perp' ? (opening * Number(limitPrice || 0)) / lev + notional * (HL_TAKER_FEE_PCT / 100) : 0;
  const noMargin = market.kind === 'perp' && freeMargin !== null && marginNeeded > freeMargin;

  const tooLarge = strictMax !== null && notional > strictMax;
  const tooSmall = notional > 0 && notional < MIN_ORDER_USD;
  const outOfBand = strict && mid !== null && Number(limitPrice) > 0 && Math.abs(Number(limitPrice) / mid - 1) > band;

  // Buying power for the size slider: margin × leverage, less the taker fee, so 100% is an order that goes through.
  const byMargin = freeMargin !== null ? (freeMargin * lev) / (1 + (HL_TAKER_FEE_PCT / 100) * lev) : null;
  const available = strictMax !== null && byMargin !== null ? Math.min(byMargin, strictMax) : byMargin;
  const pct = available && pricing > 0 && coins > 0 ? Math.min(100, ((coins * pricing) / available) * 100) : 0;

  // Liquidation estimate for this market after the order, cross margin: the price at which the account's value falls
  // to the maintenance margin (half the initial margin at the market's max leverage), other positions held still.
  const liquidation = (() => {
    if (market.kind !== 'perp' || !account) return null;
    // No size typed yet: the current position's liquidation price, as Hyperliquid shows it.
    if (!(Number(sizeText) > 0) || !(pricing > 0)) return position?.liquidationPx ?? null;
    const after = held + (isBuy ? 1 : -1) * Number(sizeText);
    if (Math.abs(after) < 1e-12) return null;
    const others = account.positions.filter((p) => p.coin !== market.coin);
    const otherNotional = others.reduce((sum, p) => sum + Math.abs(p.positionValue), 0);
    const maintenance = 1 / (2 * (market.maxLeverage ?? 1));
    const equity = account.accountValue - (reduceOnly ? 0 : notional * (HL_TAKER_FEE_PCT / 100));
    const px = pricing - (equity - maintenance * (Math.abs(after) * pricing + otherNotional)) / after;
    return px > 0 ? px : null;
  })();

  return {
    slippage,
    strictMax,
    limitPrice,
    triggerPx,
    pricing,
    coins,
    sizeText,
    notional,
    freeMargin,
    held,
    marginNeeded,
    noMargin,
    tooLarge,
    tooSmall,
    outOfBand,
    available,
    pct,
    liquidation,
  };
}

/** The size field's text for a slider position; null when there is nothing to size against. */
export function sizeAtPct(
  pct: number,
  available: number | null,
  pricing: number,
  unit: SizeUnit,
  szDecimals: number,
): string | null {
  if (!available || pricing <= 0) return null;
  const usdValue = (available * pct) / 100;
  return unit === 'usd' ? String(Math.floor(usdValue * 100) / 100) : formatSize(usdValue / pricing, szDecimals);
}

/** The same size written in the other unit: USD to the cent, coins to the market's decimals. */
export function convertSize(coins: number, pricing: number, next: SizeUnit, szDecimals: number): string {
  return next === 'usd' ? String(Math.round(coins * pricing * 100) / 100) : formatSize(coins, szDecimals);
}

/** Part of a position to close, in coins, for a slider position: 100% is the whole position, to the coin. */
export function closeSizeAtPct(positionSize: number, pct: number, szDecimals: number): string {
  const whole = Math.abs(positionSize);
  const share = Math.min(100, Math.max(0, pct));
  return formatSize(share >= 100 ? whole : (whole * share) / 100, szDecimals);
}

/** The share of a position a close size is, 0–100 (capped: a size past the position closes it all). */
export function closePctOfSize(size: number, positionSize: number): number {
  const whole = Math.abs(positionSize);
  if (!(whole > 0) || !(size > 0)) return 0;
  return Math.min(100, (size / whole) * 100);
}

/** How a take-profit gain or stop loss is typed: percent of the entry price, or USD of PnL on the size. */
export type GainUnit = 'pct' | 'usd';

/**
 * The TP or SL price for a gain (TP) or loss (SL) typed as a positive number. In percent it is a move of the entry
 * price; in USD it is the PnL on `size` coins. A long takes profit above its entry and stops below it; a short the
 * other way round. Null when there is nothing to compute from.
 */
export function tpslPrice(
  kind: 'tp' | 'sl',
  entry: number,
  value: number,
  unit: GainUnit,
  isLong: boolean,
  size: number,
): number | null {
  if (!(entry > 0) || !(value >= 0)) return null;
  // Price moves up for a long's TP and a short's SL.
  const up = (kind === 'tp') === isLong;
  const move = unit === 'pct' ? entry * (value / 100) : size > 0 ? value / size : null;
  if (move === null) return null;
  const px = up ? entry + move : entry - move;
  return px > 0 ? px : null;
}

/** The gain (TP) or loss (SL) a trigger price means, in percent of the entry and in USD on `size` coins; positive
 *  when the price is on the right side of the entry, negative when it is on the wrong one. */
export function tpslGain(
  kind: 'tp' | 'sl',
  entry: number,
  price: number,
  isLong: boolean,
  size: number,
): { pct: number; usd: number } {
  if (!(entry > 0)) return { pct: 0, usd: 0 };
  const up = (kind === 'tp') === isLong;
  const move = up ? price - entry : entry - price;
  return { pct: (move / entry) * 100, usd: move * size };
}

/** A take-profit must sit on the profitable side of the reference price, a stop on the losing one. */
export function tpslOnRightSide(kind: 'tp' | 'sl', reference: number, price: number, isLong: boolean): boolean {
  const up = (kind === 'tp') === isLong;
  return up ? price > reference : price < reference;
}

export type ScaleInput = {
  /** First and last price of the ladder, either order. */
  start: number;
  end: number;
  /** Number of orders, 2 or more. */
  count: number;
  /** Size of the last order over the size of the first: 1 is even; 2 puts twice as much at the end. */
  skew: number;
  /** The whole ladder's size, in coins. */
  totalCoins: number;
  szDecimals: number;
  kind: MarketKind;
};

/**
 * A scale order's rungs: `count` limit orders evenly spaced from `start` to `end`, sizes growing linearly from the
 * first to the last by `skew` and adding up to `totalCoins` (each rounded to the market's lot; rungs that round to
 * nothing are dropped).
 */
export function scaleOrders(input: ScaleInput): { price: string; size: string }[] {
  const { start, end, count, skew, totalCoins, szDecimals, kind } = input;
  if (!(start > 0) || !(end > 0) || !(count >= 2) || !(totalCoins > 0) || !(skew > 0)) return [];
  const n = Math.floor(count);
  const weights = Array.from({ length: n }, (_, i) => 1 + (skew - 1) * (i / (n - 1)));
  const sum = weights.reduce((a, b) => a + b, 0);
  return weights
    .map((w, i) => ({
      price: formatPrice(start + ((end - start) * i) / (n - 1), szDecimals, kind),
      size: formatSize((totalCoins * w) / sum, szDecimals),
    }))
    .filter((rung) => Number(rung.size) > 0);
}

/** TWAP running time the exchange takes: whole minutes, 5 to 1440 (24 hours). */
export const TWAP_MINUTES = { min: 5, max: 1440 } as const;
export const clampTwapMinutes = (minutes: number) =>
  Math.min(TWAP_MINUTES.max, Math.max(TWAP_MINUTES.min, Math.round(minutes) || TWAP_MINUTES.min));
