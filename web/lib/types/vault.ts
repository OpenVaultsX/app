import { z } from 'zod';
import type { Address } from 'viem';

import { factoryConstants } from '@/lib/contracts/generated/constants';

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

/** Limits mirror VaultFactory validation so the form fails before the transaction does. */
export const createVaultSchema = z
  .object({
    name: z.string().trim().min(1).max(48),
    symbol: z
      .string()
      .trim()
      .min(1)
      .max(12)
      .regex(/^[A-Za-z0-9]+$/),
    mode: z.enum(TradingMode),
    seedUsdc: z.number().min(100),
    performanceFeePct: z.number().min(0).max(50),
    entryFeePct: z.number().min(0).max(1),
    closeFeePct: z.number().min(0).max(1),
    closeSlippagePct: z
      .number()
      .min(Number(factoryConstants.MIN_CLOSE_SLIPPAGE_BPS) / 100)
      .max(Number(factoryConstants.MAX_CLOSE_SLIPPAGE_BPS) / 100),
    minLeaderSharePct: z
      .number()
      .min(0)
      .max(Number(factoryConstants.MAX_MIN_LEADER_SHARE_BPS) / 100),
    maxDrawdownPct: z.number().min(3).max(100),
    priceBandPct: z.number().min(0).max(2),
    // At most the whole NAV per order; strict vaults need at least MIN_ORDER_NOTIONAL_PCT (below).
    maxOrderNotionalPct: z.number().min(0).max(100),
    lockupHours: z
      .number()
      .int()
      .min(0)
      .max(Number(factoryConstants.MAX_LOCKUP) / 3600),
    liquidityBufferPct: z
      .number()
      .min(0)
      .max(Number(factoryConstants.MAX_LIQUIDITY_BUFFER_BPS) / 100),
    // No cap on a Public vault's list (only the 30 assets held at once are capped, at trading time).
    markets: z.array(z.number().int().min(0)),
    initialAgent: z
      .string()
      .regex(/^0x[0-9a-fA-F]{40}$/)
      .or(z.literal('')),
    gasHype: z.number().min(0),
    /** Strict mode: most perp notional of all positions together, in times the NAV (50 = no cap). */
    maxExposureX: z
      .number()
      .min(Number(factoryConstants.MIN_EXPOSURE_BPS) / 10_000)
      .max(Number(factoryConstants.NO_EXPOSURE_CAP_BPS) / 10_000),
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
    maxExposureBps: Math.round(values.maxExposureX * 10_000),
  };
}
