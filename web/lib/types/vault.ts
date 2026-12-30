import { z } from 'zod';
import type { Address } from 'viem';

import { factoryConstants, vaultConstants } from '@/lib/contracts/generated/constants';
import { REFERRAL_CODE_RE } from '@/lib/referrals/code';
import { byteLength } from '@/lib/types/profile';
import { usdcToNumber } from '@/lib/utils/format';

/** Which way money goes in a deposit/withdraw form. */
export type Side = 'deposit' | 'withdraw';

/** Mirrors TradingMode in contracts/src/types/VaultTypes.sol. */
export enum TradingMode {
  Agent = 0,
  Strict = 1,
}

/** Smallest order cap a strict vault may set: one order must reach HyperCore's 10 USD minimum at the minimum seed
 *  (VaultFactory._validate). */
export const MIN_ORDER_NOTIONAL_PCT =
  (Number(factoryConstants.MIN_ORDER_USD) / Number(factoryConstants.MIN_SEED)) * 100;

const BPS = 10_000;
const pct = (bps: bigint) => Number(bps) / 100;

/** VaultFactory._validate's literal limits: name and symbol lengths in bytes, and the drawdown floor (3%; 100% turns
 *  the stop off). */
export const NAME_MAX = 48;
export const SYMBOL_MAX = 12;
export const DRAWDOWN_MIN_PCT = Number(factoryConstants.MIN_DRAWDOWN_BPS) / 100;
/** OpenVaultBase._belowDrawdown: a slower fall trips the stop at twice its size below the peak, at most this far. The
 *  peak is never below the day's price, so every stop from here on is the same one. */
export const DRAWDOWN_PEAK_MAX_PCT = Number(vaultConstants.DRAWDOWN_PEAK_CAP_BPS) / 100;
/** Smallest seed the factory can ever require (VaultFactory.MIN_SEED), in USDC; the live floor is limits().minSeed. */
export const MIN_SEED_USDC = usdcToNumber(factoryConstants.MIN_SEED);
/** Exposure cap range in times the NAV (MIN_EXPOSURE_BPS to NO_EXPOSURE_CAP_BPS; the top means no cap). */
export const EXPOSURE_MIN_X = Number(factoryConstants.MIN_EXPOSURE_BPS) / BPS;
export const EXPOSURE_NONE_X = Number(factoryConstants.NO_EXPOSURE_CAP_BPS) / BPS;

/** Limits mirror VaultFactory validation so the form fails before the transaction does. */
export const createVaultSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1)
      .refine((name) => byteLength(name) <= NAME_MAX),
    symbol: z
      .string()
      .trim()
      .min(1)
      .max(SYMBOL_MAX)
      .regex(/^[A-Za-z0-9]+$/),
    mode: z.enum(TradingMode),
    seedUsdc: z.number().min(MIN_SEED_USDC),
    performanceFeePct: z.number().min(0).max(pct(factoryConstants.MAX_PERFORMANCE_FEE_BPS)),
    entryFeePct: z.number().min(0).max(pct(factoryConstants.MAX_ENTRY_FEE_BPS)),
    closeFeePct: z.number().min(0).max(pct(factoryConstants.MAX_CLOSE_FEE_BPS)),
    closeSlippagePct: z
      .number()
      .min(pct(factoryConstants.MIN_CLOSE_SLIPPAGE_BPS))
      .max(pct(factoryConstants.MAX_CLOSE_SLIPPAGE_BPS)),
    minLeaderSharePct: z.number().min(0).max(pct(factoryConstants.MAX_MIN_LEADER_SHARE_BPS)),
    maxDrawdownPct: z.number().min(DRAWDOWN_MIN_PCT).max(100),
    priceBandPct: z.number().min(0).max(pct(factoryConstants.MAX_PRICE_BAND_BPS)),
    // At most the whole NAV per order; strict vaults need at least MIN_ORDER_NOTIONAL_PCT (below).
    maxOrderNotionalPct: z.number().min(0).max(100),
    lockupHours: z
      .number()
      .int()
      .min(0)
      .max(Number(factoryConstants.MAX_LOCKUP) / 3600),
    liquidityBufferPct: z.number().min(0).max(pct(factoryConstants.MAX_LIQUIDITY_BUFFER_BPS)),
    // No cap on a Public vault's list (only the 30 assets held at once are capped, at trading time).
    markets: z.array(z.number().int().min(0)),
    initialAgent: z
      .string()
      .regex(/^0x[0-9a-fA-F]{40}$/)
      .or(z.literal('')),
    gasHype: z.number().min(0),
    /** Strict mode: most perp notional of all positions together, in times the NAV (50 = no cap). */
    maxExposureX: z.number().min(EXPOSURE_MIN_X).max(EXPOSURE_NONE_X),
    /** The referral code the leader arrived with (ReferralRouter), lower case; empty for none. */
    referralCode: z.string().regex(REFERRAL_CODE_RE).or(z.literal('')),
  })
  .superRefine((value, ctx) => {
    if (value.mode !== TradingMode.Strict) return;
    if (value.markets.length === 0) ctx.addIssue({ code: 'custom', path: ['markets'], message: 'required' });
    if (value.priceBandPct <= 0) ctx.addIssue({ code: 'custom', path: ['priceBandPct'], message: 'required' });
    if (value.maxOrderNotionalPct < MIN_ORDER_NOTIONAL_PCT) {
      ctx.addIssue({ code: 'custom', path: ['maxOrderNotionalPct'], message: 'required' });
    }
  });

export type CreateVaultFormValues = z.infer<typeof createVaultSchema>;

/** Where a Public vault's market list comes from: the most traded perps today, the majors, or ticked one by one. */
export const MARKET_LISTS = ['top', 'majors', 'own'] as const;
export type MarketList = (typeof MARKET_LISTS)[number];

/** The create form's draft: what is sent, and how the leader picked it (kept with the draft, not sent). */
export const createDraftSchema = createVaultSchema.and(
  z.object({
    marketList: z.enum(MARKET_LISTS),
    /** The list ticked one by one, kept while another one is chosen. */
    ownMarkets: z.array(z.number().int().min(0)),
    /** The share symbol was typed, not taken from the name. */
    ownSymbol: z.boolean(),
    /** API vault: the leader brings a key (its address is `initialAgent`) instead of one made with the vault. */
    ownKey: z.boolean(),
  }),
);
export type CreateDraft = z.infer<typeof createDraftSchema>;

/** Argument for VaultFactory.createVault's VaultParams struct. */
export type VaultParamsArg = {
  name: string;
  symbol: string;
  mode: number;
  performanceFeeBps: number;
  entryFeeBps: number;
  closeFeeBps: number;
  minLeaderShareBps: number;
  maxDrawdownBps: number;
  closeSlippageBps: number;
  priceBandBps: number;
  maxOrderNotionalBps: number;
  initialAgent: Address;
  markets: readonly number[];
  lockupSeconds: number;
  liquidityBufferBps: number;
  maxExposureBps: number;
};

/** The exposure cap the create form starts at (the 3x every vault had before it became a choice). */
export const DEFAULT_EXPOSURE_X = 3;

const pctToBps = (pct: number) => Math.round(pct * 100);

export function toVaultParams(values: CreateVaultFormValues): VaultParamsArg {
  return {
    name: values.name,
    symbol: values.symbol,
    mode: values.mode,
    performanceFeeBps: pctToBps(values.performanceFeePct),
    entryFeeBps: pctToBps(values.entryFeePct),
    closeFeeBps: pctToBps(values.closeFeePct),
    minLeaderShareBps: pctToBps(values.minLeaderSharePct),
    maxDrawdownBps: pctToBps(values.maxDrawdownPct),
    closeSlippageBps: pctToBps(values.closeSlippagePct),
    priceBandBps: pctToBps(values.priceBandPct),
    maxOrderNotionalBps: pctToBps(values.maxOrderNotionalPct),
    initialAgent: (values.initialAgent || '0x0000000000000000000000000000000000000000') as Address,
    markets: values.mode === TradingMode.Strict ? values.markets : [],
    lockupSeconds: values.lockupHours * 3600,
    liquidityBufferBps: pctToBps(values.liquidityBufferPct),
    maxExposureBps: Math.round(values.maxExposureX * BPS),
  };
}
