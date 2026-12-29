import { isAddress, parseEther, parseUnits, type Abi, type Address } from 'viem';

import { USDC_DECIMALS } from '@/lib/utils/format';

/** VaultFactory.limits() as returned by the contract. */
export type Limits = {
  maxPerformanceFeeBps: number;
  maxEntryFeeBps: number;
  maxCloseFeeBps: number;
  maxCloseSlippageBps: number;
  maxPriceBandBps: number;
  minLeaderShareBps: number;
  minSeed: bigint;
};

/** Sends one owner call through the panel's shared tx; null if the contract is not deployed. */
export type Send = (
  address: Address | undefined,
  abi: Abi,
  functionName: string,
  args: unknown[],
  value?: bigint,
) => Promise<unknown> | null;

/** "20" or "20%" becomes 2000 bps; null if not a percentage. */
export const toBps = (input: string): number | null => {
  const value = Number(input.replace('%', ''));
  return Number.isFinite(value) && value >= 0 ? Math.round(value * 100) : null;
};

/** Runs the call with the typed percentage in bps, or returns null if it is not one. */
export const withBps = (input: string, run: (bps: number) => Promise<unknown> | null) => {
  const bps = toBps(input);
  return bps === null ? null : run(bps);
};

/** "0.01" or "0.01%" becomes 100 millionths (the platform entry fee's unit); null if not a percentage. */
export const toPpm = (input: string): number | null => {
  const value = Number(input.replace('%', ''));
  return Number.isFinite(value) && value >= 0 ? Math.round(value * 10_000) : null;
};

/** Runs the call with the typed percentage in millionths, or returns null if it is not one. */
export const withPpm = (input: string, run: (ppm: number) => Promise<unknown> | null) => {
  const ppm = toPpm(input);
  return ppm === null ? null : run(ppm);
};

/** A whole number typed in ("30"); null otherwise. */
export const toWhole = (input: string): number | null => (/^\d+$/.test(input) ? Number(input) : null);

/** "on" / "off" (or true / false), as a flag tunable takes it; null for anything else. */
export const toOnOff = (input: string): boolean | null => {
  const word = input.trim().toLowerCase();
  if (word === 'on' || word === 'true') return true;
  if (word === 'off' || word === 'false') return false;
  return null;
};

/** The value if it lies within [min, max] (the contract's bounds), else null so the row shows it as invalid. */
export const inRange = <T extends number | bigint>(value: T | null, min: T, max: T): T | null =>
  value !== null && value >= min && value <= max ? value : null;

/** A positive plain decimal ("12", "0.5"): what parseEther/parseUnits accept, unlike Number ("1e3", " 12 "). */
export const isAmount = (input: string) => /^\d+(\.\d+)?$/.test(input) && /[1-9]/.test(input);

/** "10" HYPE in wei; null if parseEther rejects it. */
export const parseHype = (input: string): bigint | null => {
  try {
    return parseEther(input);
  } catch {
    return null;
  }
};

/** "100" USDC in base units; null if parseUnits rejects it. */
export const parseUsdc = (input: string): bigint | null => {
  try {
    return parseUnits(input, USDC_DECIMALS);
  } catch {
    return null;
  }
};

/** "0x…, 50" becomes the builder address and its max fee rate; null if malformed. */
export const parseBuilder = (input: string): [Address, bigint] | null => {
  const [address, rate] = input.split(',').map((part) => part.trim());
  return isAddress(address) && Number.isInteger(Number(rate)) ? [address, BigInt(rate)] : null;
};

/** "0x…, on|off" becomes the vault address and whether its deposits are paused; null if malformed. */
export const parseTargetPause = (input: string): [Address, boolean] | null => {
  const [address, state] = input.split(',').map((part) => part.trim());
  return isAddress(address) && (state === 'on' || state === 'off') ? [address, state === 'on'] : null;
};
