import { NUMBER_LOCALE } from '@/lib/utils/format';

/**
 * Hyperliquid order precision rules (https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/tick-and-lot-size):
 * - size: at most `szDecimals` decimals;
 * - price: at most 5 significant figures and at most (6 - szDecimals) decimals for perps, (8 - szDecimals) for spot.
 *   Integer prices are always allowed.
 */
export type MarketKind = 'perp' | 'spot';

const MAX_DECIMALS: Record<MarketKind, number> = { perp: 6, spot: 8 };

export function formatSize(size: number, szDecimals: number): string {
  const factor = 10 ** szDecimals;
  return trimZeros((Math.floor(size * factor + 1e-9) / factor).toFixed(szDecimals));
}

export function formatPrice(price: number, szDecimals: number, kind: MarketKind): string {
  if (Number.isInteger(price)) return price.toString();
  const maxDecimals = Math.max(MAX_DECIMALS[kind] - szDecimals, 0);
  const significant = Number(price.toPrecision(5));
  return trimZeros(significant.toFixed(maxDecimals));
}

/** A price as the exchange would round it, written for people: with thousands separators. */
export function displayPrice(price: number, szDecimals: number, kind: MarketKind): string {
  return Number(formatPrice(price, szDecimals, kind)).toLocaleString(NUMBER_LOCALE, { maximumFractionDigits: 8 });
}

/** Aggressive limit price for an IOC "market" order: mid moved by `slippage` in the trade's direction. */
export function marketPrice(mid: number, isBuy: boolean, slippage: number, szDecimals: number, kind: MarketKind) {
  return formatPrice(mid * (isBuy ? 1 + slippage : 1 - slippage), szDecimals, kind);
}

/** CoreWriter prices and sizes are 1e8 * human value (strict-mode orders go through the vault contract). */
export function toCoreWriterUnits(value: string): bigint {
  const [whole, fraction = ''] = value.split('.');
  return BigInt(whole) * 10n ** 8n + BigInt((fraction + '00000000').slice(0, 8));
}

function trimZeros(value: string): string {
  return value.includes('.') ? value.replace(/\.?0+$/, '') : value;
}
