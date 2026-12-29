import type { Market } from '@/lib/types/market';

/** Hyperliquid's own pictures of its markets. A name without one is answered with a page: an error to an <img>. */
const PICTURES = 'https://app.hyperliquid.xyz/coins';

export const coinIconUrl = (name: string) => `${PICTURES}/${encodeURIComponent(name)}.svg`;

/** Black drawings with nothing behind them: on a dark page they need a light disc. */
const BLACK: ReadonlySet<string> = new Set([
  'ADA',
  'AR',
  'BIGTIME',
  'CFX',
  'DYM',
  'ETH',
  'FARTCOIN',
  'GALA',
  'GOAT',
  'MEGA',
  'NEAR',
  'ONDO',
  'WLD',
  'XLM',
  'XRP',
  'io:ANTH',
]);

export const isBlackIcon = (name: string) => BLACK.has(name);

/** "TSLA" of a HIP-3 dex's "xyz:TSLA"; a coin of the main dex is its own ticker. */
export const tickerOf = (coin: string) => coin.slice(coin.indexOf(':') + 1);

/**
 * The names Hyperliquid may keep each market's picture under, by asset, the likeliest first. "kPEPE" is a thousand
 * PEPE; a HIP-3 perp without a picture of its own takes the one another dex has for the same ticker; a spot pair takes
 * the picture of the perp that prices it (`spotPerps`: spot asset to perp asset).
 */
export function coinIconNames(
  markets: readonly Market[],
  spotPerps: ReadonlyMap<number, number>,
): ReadonlyMap<number, readonly string[]> {
  const byTicker = new Map<string, string[]>();
  for (const { dex, coin } of markets) {
    if (dex) byTicker.set(tickerOf(coin), [...(byTicker.get(tickerOf(coin)) ?? []), coin]);
  }
  const names = new Map<number, readonly string[]>();
  for (const { kind, dex, coin, asset } of markets) {
    if (dex) names.set(asset, [coin, ...(byTicker.get(tickerOf(coin)) ?? []).filter((other) => other !== coin)]);
    else if (kind === 'perp') names.set(asset, [coin.replace(/^k(?=[A-Z])/, '')]);
  }
  for (const [spot, perp] of spotPerps) names.set(spot, names.get(perp) ?? []);
  return names;
}
