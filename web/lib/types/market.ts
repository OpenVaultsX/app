import { vaultConstants } from '@/lib/contracts/generated/constants';
import type { MarketKind } from '@/lib/hyperliquid/precision';

/** Order asset ids (OpenVaultBase): main-dex perps below SPOT_ASSET_OFFSET, spot pairs SPOT_ASSET_OFFSET + spot index,
 *  HIP-3 perps HIP3_ASSET_OFFSET + dex × SPOT_ASSET_OFFSET + index. */
const SPOT_OFFSET = Number(vaultConstants.SPOT_ASSET_OFFSET);
const HIP3_OFFSET = Number(vaultConstants.HIP3_ASSET_OFFSET);

/** The order asset id of spot pair `spotIndex`. */
export const spotAsset = (spotIndex: number) => SPOT_OFFSET + spotIndex;
/** The spot index of a spot pair's asset id. */
export const spotIndexOf = (asset: number) => asset - SPOT_OFFSET;
export const isSpotAsset = (asset: number) => asset >= SPOT_OFFSET && asset < HIP3_OFFSET;
/** A perp on any dex (main or HIP-3), not a spot pair. */
export const isPerpAsset = (asset: number) => asset < SPOT_OFFSET || asset >= HIP3_OFFSET;
export const isMainPerpAsset = (asset: number) => asset < SPOT_OFFSET;
export const isHip3Asset = (asset: number) => asset >= HIP3_OFFSET;
/** The HIP-3 dex index of a HIP-3 perp's asset id. */
export const hip3DexOf = (asset: number) => Math.floor((asset - HIP3_OFFSET) / SPOT_OFFSET);
/** The perp's index within its HIP-3 dex. */
export const hip3IndexOf = (asset: number) => (asset - HIP3_OFFSET) % SPOT_OFFSET;
/** The asset id of perp `index` on HIP-3 dex `dex`. */
export const hip3Asset = (dex: number, index: number) => HIP3_OFFSET + dex * SPOT_OFFSET + index;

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
  /** Spot pairs: the base token's index (what OpenVault.trackSpot takes). */
  token?: number;
};

/** A market's name by order asset id ("BTC-PERP"), "#id" while the market list does not have it. */
export const marketLabel = (markets: readonly Pick<Market, 'asset' | 'label'>[] | undefined, asset: number) =>
  markets?.find((m) => m.asset === asset)?.label ?? `#${asset}`;
