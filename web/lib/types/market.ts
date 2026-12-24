import type { MarketKind } from '@/lib/hyperliquid/precision';

/** Order sizes typed in coins or in USD. */
export type SizeUnit = 'coin' | 'usd';

/** A tradable Hyperliquid market as the terminal sees it. */
export type Market = {
  kind: MarketKind;
  /** Order asset id: perp index, or 10000 + spot index. */
  asset: number;
  /** Coin key for info/WebSocket requests: "BTC" for perps, "@107" for spot. */
  coin: string;
  /** Human-readable name: "BTC-PERP", "HYPE/USDC". */
  label: string;
  szDecimals: number;
  maxLeverage?: number;
  /** HIP-3 perps: the builder dex's name ("XYZ"); undefined on the main dex and spot. */
  dex?: string;
};
