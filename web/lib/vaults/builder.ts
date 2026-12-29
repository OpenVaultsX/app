import { zeroAddress, type Address } from 'viem';

/**
 * Which builder code an API order of a vault carries. A vault created with a leader referrer approves two builders
 * (OpenVault.referrerBuilder next to the platform's `builder`): the referrer's goes first when that wallet can take
 * builder fees, otherwise the platform's, and none when neither is approved or the site charges no fee.
 */

/** Least perp account value (USDC) a builder needs on HyperCore to take builder fees (knowledge V10). */
export const BUILDER_MIN_PERP_VALUE_USD = 100;

export type BuilderChoice = {
  builder: Address;
  /** Fee rate the order carries, tenths of a basis point: the site's, capped by what the vault approved for it. */
  fee: number;
  /** Who the fee goes to. */
  source: 'referrer' | 'platform';
};

export type BuilderInput = {
  /** The site's fee rate (NEXT_PUBLIC_BUILDER_FEE), tenths of a basis point; 0 sends every order without a builder. */
  siteFee: number;
  /** The platform builder the vault approved and its approved rate (`builder`, `builderMaxFeeRate`). */
  platform: Address;
  platformMax: number;
  /** The leader referrer the vault approved and its rate (`referrerBuilder`, `referrerBuilderMaxFeeRate`); zero none. */
  referrer: Address;
  referrerMax: number;
  /** Whether the referrer holds BUILDER_MIN_PERP_VALUE_USD of perp account value: null while unknown or unreadable. */
  referrerEligible: boolean | null;
};

/** Whether `accountValue` (USDC) lets a wallet take builder fees. */
export const builderEligible = (accountValue: number): boolean =>
  Number.isFinite(accountValue) && accountValue >= BUILDER_MIN_PERP_VALUE_USD;

/**
 * The referrer's builder when it is approved and known to be eligible; else the platform's when approved; else none.
 * An unknown or failed eligibility read counts as not eligible, so an order never waits for it or fails because of it.
 */
export function chooseBuilder(input: BuilderInput): BuilderChoice | null {
  if (input.siteFee <= 0) return null;
  if (input.referrer !== zeroAddress && input.referrerMax > 0 && input.referrerEligible === true) {
    return { builder: input.referrer, fee: Math.min(input.siteFee, input.referrerMax), source: 'referrer' };
  }
  if (input.platform !== zeroAddress && input.platformMax > 0) {
    return { builder: input.platform, fee: Math.min(input.siteFee, input.platformMax), source: 'platform' };
  }
  return null;
}
