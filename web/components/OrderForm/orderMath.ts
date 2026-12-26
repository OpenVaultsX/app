import { MARKET_SLIPPAGE } from '@/lib/config/constants';
import { formatPrice, formatSize, marketPrice } from '@/lib/hyperliquid/precision';
import type { CoreAccountView } from '@/lib/types/core';
import type { Market, SizeUnit } from '@/lib/types/market';
import { usdcToNumber } from '@/lib/utils/format';
import { BPS, HL_TAKER_FEE_PCT } from '@/lib/vaults/math';

export type OrderType = 'limit' | 'market';

/** What the order ticket holds, plus the market, vault limits and account it is checked against. */
export type OrderInput = {
  isBuy: boolean;
  type: OrderType;
  /** Limit price as typed. */
  price: string;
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
  const limitPrice =
    type === 'market' && mid !== null
      ? marketPrice(mid, isBuy, slippage, market.szDecimals, market.kind)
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
    pricing,
    coins,
    sizeText,
    notional,
    freeMargin,
    held,
    marginNeeded,
    noMargin,
    tooLarge,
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
