import { vaultConstants } from '../contracts/generated/constants.ts';

/**
 * Chain integers to plain numbers, one spelling for both packages. USDC has 6 decimals; shares and share prices
 * (USDC per share, `OpenVault.PRICE_SCALE`) 18. The plain numbers are for figures and charts, never for amounts
 * sent on-chain (`sharesValue` keeps the contract's bigint arithmetic for those).
 */
export const USDC_DECIMALS = 6;
export const SHARE_DECIMALS = 18;
export const PRICE_DECIMALS = 18;
/** OpenVault.PRICE_SCALE: share price = USDC (6 dec) × 1e30 / shares (18 dec). */
export const PRICE_SCALE = vaultConstants.PRICE_SCALE;

type Raw = bigint | string | number;

const toNumber = (v: Raw) => (typeof v === 'number' ? v : Number(v));

/** USDC base units (6 decimals) as USD. */
export const usdcToNumber = (value: Raw): number => toNumber(value) / 10 ** USDC_DECIMALS;

/** Shares (18 decimals) as a number of shares. */
export const sharesToNumber = (value: Raw): number => toNumber(value) / 10 ** SHARE_DECIMALS;

/** A share price (18 decimals) as USDC per share. */
export const priceToNumber = (value: Raw): number => toNumber(value) / 10 ** PRICE_DECIMALS;

/** The same, null for a missing raw value. */
export const usdcOrNull = (value: Raw | null | undefined): number | null =>
  value === null || value === undefined ? null : usdcToNumber(value);
export const priceOrNull = (value: Raw | null | undefined): number | null =>
  value === null || value === undefined ? null : priceToNumber(value);

/** What `shares` are worth at `price` (USDC, 6 decimals), exactly as the contract computes it. */
export function sharesValue(shares: bigint, price: bigint): bigint {
  return (shares * price) / PRICE_SCALE;
}
