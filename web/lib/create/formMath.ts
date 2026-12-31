import { formatEther, parseEther, parseUnits } from 'viem';

import { SMALL_BLOCK_GAS } from '@/lib/config/constants';
import { creationGas as measured, factoryConstants as F } from '@/lib/contracts/generated/constants';
import { hip3DexOf, isHip3Asset, isSpotAsset, spotAsset } from '@/lib/types/market';
import {
  DRAWDOWN_MIN_PCT,
  EXPOSURE_MIN_X,
  EXPOSURE_NONE_X,
  MIN_ORDER_NOTIONAL_PCT,
  MIN_SEED_USDC,
} from '@/lib/types/vault';
import { NUMBER_LOCALE, USDC_DECIMALS, usdcToNumber } from '@/lib/utils/format';

/** VaultFactory.limits() as read from the chain, in basis points. */
type FactoryLimits = {
  maxPerformanceFeeBps: number;
  maxEntryFeeBps: number;
  maxCloseFeeBps: number;
  maxPriceBandBps: number;
  minLeaderShareBps: number;
  minSeed?: bigint;
};

/** Ranges the platform currently allows new vaults, in percent. Before the read lands: the factory's hard caps, which
 *  the live limits on mainnet equal (2026-12-31). */
export function readLimits(data: FactoryLimits | undefined) {
  return {
    performance: (data ? data.maxPerformanceFeeBps : Number(F.MAX_PERFORMANCE_FEE_BPS)) / 100,
    entry: (data ? data.maxEntryFeeBps : Number(F.MAX_ENTRY_FEE_BPS)) / 100,
    close: (data ? data.maxCloseFeeBps : Number(F.MAX_CLOSE_FEE_BPS)) / 100,
    band: (data ? data.maxPriceBandBps : Number(F.MAX_PRICE_BAND_BPS)) / 100,
    minShare: data ? data.minLeaderShareBps / 100 : 0,
    seed: data?.minSeed !== undefined ? usdcToNumber(data.minSeed) : MIN_SEED_USDC,
  };
}

export type Limits = ReturnType<typeof readLimits>;

/** What a new vault may be set to, for every number the form sends: the platform's limits and the contracts'. */
export function ranges(limit: Limits) {
  return {
    performanceFeePct: { min: 0, max: limit.performance },
    entryFeePct: { min: 0, max: limit.entry },
    closeFeePct: { min: 0, max: limit.close },
    minLeaderSharePct: { min: limit.minShare, max: Number(F.MAX_MIN_LEADER_SHARE_BPS) / 100 },
    priceBandPct: { min: 0.1, max: limit.band },
    maxOrderNotionalPct: { min: MIN_ORDER_NOTIONAL_PCT, max: 100 },
    maxExposureX: { min: EXPOSURE_MIN_X, max: EXPOSURE_NONE_X },
    lockupHours: { min: 0, max: Number(F.MAX_LOCKUP) / 3600 },
    liquidityBufferPct: { min: 0, max: Number(F.MAX_LIQUIDITY_BUFFER_BPS) / 100 },
    // VaultFactory._validate: 3% to 100%; 100% turns the drawdown stop off.
    maxDrawdownPct: { min: DRAWDOWN_MIN_PCT, max: 100 },
  } as const;
}

export type RangeKey = keyof ReturnType<typeof ranges>;

/** An exposure cap as the four steps of the site's risk meter: 1 up to 2x, 2 up to 5x, 3 up to 15x, 4 above. */
export const exposureLevel = (x: number) => (x <= 2 ? 1 : x <= 5 ? 2 : x <= 15 ? 3 : 4);

/** HIP-3 dexes whose VaultFactory.hip3Dex flag reads true. */
export function allowedHip3Dexes(dexes: readonly number[], flags: readonly { result?: unknown }[] | undefined) {
  return new Set(dexes.filter((_, i) => flags?.[i]?.result === true).map(Number));
}

/** Spot assets the platform allows, each with the perp whose oracle prices it (spotOracle is perp + 1). */
export function allowedSpotOracles(spots: readonly bigint[], oracles: readonly { result?: unknown }[] | undefined) {
  return new Map(
    spots.flatMap((spotIndex, i) => {
      const oracle = Number(oracles?.[i]?.result ?? 0);
      return oracle > 0 ? [[spotAsset(Number(spotIndex)), oracle - 1] as const] : [];
    }),
  );
}

export function parseUnitsSafe(value: number): bigint {
  return Number.isFinite(value) && value >= 0 ? parseUnits(value.toString(), USDC_DECIMALS) : 0n;
}

export const hypeAmount = (wei: bigint) =>
  Number(formatEther(wei)).toLocaleString(NUMBER_LOCALE, { maximumFractionDigits: 4 });

/** HYPE sent for the vault's HyperCore gas: the form's amount, at least the factory's `minCoreGas`. */
export const coreGasWei = (gasHype: number, minCoreGas: bigint | undefined) => {
  const wanted = parseEtherSafe(gasHype);
  return minCoreGas !== undefined && minCoreGas > wanted ? minCoreGas : wanted;
};

export function parseEtherSafe(value: number): bigint {
  return Number.isFinite(value) && value >= 0 ? parseEther(value.toString()) : 0n;
}

/**
 * What creating a vault costs in gas: the vault itself (the longest name, every rule set), each market on its list by
 * kind, each HIP-3 dex they come from, and a referral code. Measured on the simulator for the factory this build
 * deploys (contracts/test/gas/CreateGas.t.sol) and fitted by scripts/sync-contracts.mjs; formMath.test.ts holds
 * the fit within a few percent of every list measured.
 */
const CREATE_GAS = {
  vault: measured.vault,
  perp: measured.perp,
  spot: measured.spot,
  hip3: measured.hip3,
  dex: measured.dex,
  referral: measured.referral,
};

const marketKind = (asset: number) => (isHip3Asset(asset) ? 'hip3' : isSpotAsset(asset) ? 'spot' : 'perp');

/** What listing these markets costs on top of the call itself: each market by kind and each HIP-3 dex they come from.
 *  The same in the creation and in a draft's `listMarkets` (both run CoreValuation.listMarkets). */
export const marketsGas = (markets: readonly number[]): bigint => {
  const dexes = new Set(markets.filter(isHip3Asset).map(hip3DexOf)).size;
  return markets.reduce((sum, asset) => sum + CREATE_GAS[marketKind(asset)], CREATE_GAS.dex * BigInt(dexes));
};

const listGas = (markets: readonly number[], referral = false) =>
  CREATE_GAS.vault + marketsGas(markets) + (referral ? CREATE_GAS.referral : 0n);

/** The creation's gas as estimated, before the 30% margin. */
export const creationEstimate = (markets: readonly number[], referral = false): bigint => listGas(markets, referral);

/** The creation's gas limit as sent (lib/contracts/write.ts adds 30% to the estimate) and whether it needs a big
 *  block: a HyperEVM small block holds 3M gas. `referral`: a referral code goes with it. */
export function creationGas(markets: readonly number[], referral = false): { limit: bigint; bigBlock: boolean } {
  const limit = (listGas(markets, referral) * 13n) / 10n;
  return { limit, bigBlock: limit > SMALL_BLOCK_GAS };
}

/** How many more perps a list takes before its vault no longer fits a small block. */
export function perpRoom(markets: readonly number[]): number {
  const left = (SMALL_BLOCK_GAS * 10n) / 13n - listGas(markets);
  return left > 0n ? Number(left / CREATE_GAS.perp) : 0;
}

/** Most perps a vault can list and still be created in a small block; a spot pair takes the room of two. */
export const SMALL_BLOCK_PERPS = perpRoom([]);
