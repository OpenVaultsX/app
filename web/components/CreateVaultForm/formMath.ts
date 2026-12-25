import { formatEther, parseEther, parseUnits } from 'viem';

import { SMALL_BLOCK_GAS } from '@/lib/config/constants';
import { factoryConstants as F } from '@/lib/contracts/generated/constants';
import { DEFAULT_EXPOSURE_X, MIN_ORDER_NOTIONAL_PCT, TradingMode, type CreateVaultFormValues } from '@/lib/types/vault';
import { NUMBER_LOCALE, USDC_DECIMALS } from '@/lib/utils/format';

/** Settings with defaults, folded under Advanced. */
export const ADVANCED = [
  'entryFeePct',
  'closeFeePct',
  'minLeaderSharePct',
  'closeSlippagePct',
  'lockupHours',
  'liquidityBufferPct',
] as const;
/** Strict mode's per-order rules, also under Advanced. */
export const STRICT = ['priceBandPct', 'maxOrderNotionalPct'] as const;
/** The fee choices shown as buttons; "Other" takes any value the platform allows. */
export const FEE_MARKS = [0, 10, 20, 30, 50];
/** VaultFactory.MIN_SEED, the smallest leader deposit. */
export const SEED_MIN = 100;

export const DEFAULTS: CreateVaultFormValues = {
  name: '',
  symbol: '',
  mode: TradingMode.Strict,
  seedUsdc: 1000,
  performanceFeePct: 20,
  // Nothing is charged on the way in or out unless the leader chooses to.
  entryFeePct: 0,
  closeFeePct: 0,
  closeSlippagePct: 1,
  // Replaced by the platform's floor (VaultFactory.limits().minLeaderShareBps) once it is read.
  minLeaderSharePct: 0,
  // 100% turns the drawdown stop off.
  maxDrawdownPct: 100,
  maxExposureX: DEFAULT_EXPOSURE_X,
  priceBandPct: 1,
  maxOrderNotionalPct: 50,
  lockupHours: 0,
  liquidityBufferPct: 0,
  markets: [],
  initialAgent: '',
  // HYPE sent to the vault's HyperCore account: HyperCore charges it as gas when USDC goes back to HyperEVM
  // (withdrawals). Fixed here; the leader can add more on the vault page.
  gasHype: 0.05,
};

export type Step = 'form' | 'approving' | 'creating';

/** VaultFactory.limits() as read from the chain, in basis points. */
type FactoryLimits = {
  maxPerformanceFeeBps: number;
  maxEntryFeeBps: number;
  maxCloseFeeBps: number;
  maxCloseSlippageBps: number;
  maxPriceBandBps: number;
  minLeaderShareBps: number;
  minSeed?: bigint;
};

/** Ranges the platform currently allows new vaults, in percent, with fallbacks before the read lands. */
export function readLimits(data: FactoryLimits | undefined) {
  return {
    performance: data ? data.maxPerformanceFeeBps / 100 : 30,
    entry: data ? data.maxEntryFeeBps / 100 : 1,
    close: data ? data.maxCloseFeeBps / 100 : 0.5,
    slippage: data ? data.maxCloseSlippageBps / 100 : 3,
    band: data ? data.maxPriceBandBps / 100 : 2,
    minShare: data ? data.minLeaderShareBps / 100 : 0,
    seed: data?.minSeed !== undefined ? Number(data.minSeed) / 1e6 : SEED_MIN,
  };
}

export type Limits = ReturnType<typeof readLimits>;

/** Every percentage under Advanced: its range, step, presets and unit. */
export function pctRanges(limit: Limits) {
  return {
    entryFeePct: { min: 0, max: limit.entry, step: 0.05, presets: [0, 0.25, 0.5, 1] },
    closeFeePct: { min: 0, max: limit.close, step: 0.01, presets: [0, 0.05, 0.1] },
    minLeaderSharePct: {
      min: limit.minShare,
      max: Number(F.MAX_MIN_LEADER_SHARE_BPS) / 100,
      step: 1,
      presets: [5, 10, 25],
    },
    closeSlippagePct: {
      min: Number(F.MIN_CLOSE_SLIPPAGE_BPS) / 100,
      max: limit.slippage,
      step: 0.1,
      presets: [0.5, 1, 2],
    },
    priceBandPct: { min: 0.1, max: limit.band, step: 0.1, presets: [0.5, 1, 2] },
    maxOrderNotionalPct: { min: MIN_ORDER_NOTIONAL_PCT, max: 100, step: 5, presets: [25, 50, 100] },
    lockupHours: { min: 0, max: Number(F.MAX_LOCKUP) / 3600, step: 1, presets: [0, 24, 72], unit: 'h' },
    liquidityBufferPct: { min: 0, max: Number(F.MAX_LIQUIDITY_BUFFER_BPS) / 100, step: 1, presets: [0, 5, 10] },
    // VaultFactory._validate: 3% to 100%; 100% turns the drawdown stop off.
    maxDrawdownPct: { min: 3, max: 100, step: 1, presets: [10, 20, 30, 100] },
  } as const;
}

export type PctKey = keyof ReturnType<typeof pctRanges>;

/** HIP-3 dexes whose VaultFactory.hip3Dex flag reads true. */
export function allowedHip3Dexes(dexes: readonly number[], flags: readonly { result?: unknown }[] | undefined) {
  return new Set(dexes.filter((_, i) => flags?.[i]?.result === true).map(Number));
}

/** Spot assets the platform allows, each with the perp whose oracle prices it (spotOracle is perp + 1). */
export function allowedSpotOracles(spots: readonly bigint[], oracles: readonly { result?: unknown }[] | undefined) {
  return new Map(
    spots.flatMap((spotIndex, i) => {
      const oracle = Number(oracles?.[i]?.result ?? 0);
      return oracle > 0 ? [[10_000 + Number(spotIndex), oracle - 1] as const] : [];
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

/** Exposure cap range in times the NAV (VaultFactory: MIN_EXPOSURE_BPS to NO_EXPOSURE_CAP_BPS; the top means no cap). */
export const EXPOSURE_MIN_X = Number(F.MIN_EXPOSURE_BPS) / 10_000;
export const EXPOSURE_NONE_X = Number(F.NO_EXPOSURE_CAP_BPS) / 10_000;

/** The exposure cap as the risk level depositors see next to it: 1 low (≤ 2x), 2 medium (≤ 5x), 3 high (≤ 15x),
 *  4 very high (above), and 4 again for no cap. */
export function exposureLevel(x: number): 1 | 2 | 3 | 4 {
  if (x >= EXPOSURE_NONE_X) return 4;
  return x <= 2 ? 1 : x <= 5 ? 2 : x <= 15 ? 3 : 4;
}

/**
 * Creation gas of a Public vault by the length of its market list: about 60k gas per listed market and 3.75M for 60
 * markets (docs/SECURITY_REVIEW.md, "No caps on a strict vault's markets"; simulator gas), so about 150k besides.
 */
export const CREATE_GAS_PER_MARKET = 60_000n;
export const CREATE_GAS_BASE = 150_000n;

/** The creation's gas limit as sent (lib/contracts/write.ts adds 30% to the estimate) and whether it needs a big
 *  block: a HyperEVM small block holds 3M gas. */
export function creationGas(markets: number): { limit: bigint; bigBlock: boolean } {
  const estimate = CREATE_GAS_BASE + CREATE_GAS_PER_MARKET * BigInt(markets);
  const limit = (estimate * 13n) / 10n;
  return { limit, bigBlock: limit > SMALL_BLOCK_GAS };
}
