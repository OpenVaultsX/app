/**
 * What the leader panel and the withdraw flow derive about a vault's HyperCore account: whether its HYPE still pays
 * for sending USDC back to HyperEVM, and when the API key expires. Pure functions; the hooks feed them.
 */

/**
 * HYPE one HyperCore → HyperEVM transfer burns: 200k gas at the next block's base fee (knowledge W10). Live base fees
 * were 0.0875–0.1 gwei (2026-12-22), so about 0.00002 HYPE per transfer; the estimate here rounds up to 0.1 gwei.
 * Without HYPE the account pays the fee in USDC instead (W10), so a short balance slows nothing but costs USDC.
 */
export const TRANSFER_GAS_HYPE = 200_000 * 0.1e-9;

/**
 * Under GAS_LOW_HYPE (lib/math/thresholds, shared with the indexer) the panel says "low": about 50 transfers left.
 * The vault's gas HYPE drains only by funds requests (withdrawals, the leader's moves), so 50 is weeks for most
 * vaults and a day for a busy one.
 */
import { DAY, GAS_LOW_HYPE, KEY_WARN_DAYS as KEY_EXPIRY_WARN_DAYS } from '@/lib/math/thresholds';

export { GAS_LOW_HYPE, KEY_WARN_DAYS as KEY_EXPIRY_WARN_DAYS } from '@/lib/math/thresholds';

/** The one-click top-up: 0.01 HYPE, about 500 transfers (and above the low mark by a margin). */
export const GAS_TOPUP_HYPE = 0.01;

export type GasLevel = 'unknown' | 'empty' | 'low' | 'ok';

export type GasState = {
  level: GasLevel;
  /** HYPE on the account's spot balance, null until read. */
  hype: number | null;
  /** How many Core → EVM transfers it covers at TRANSFER_GAS_HYPE, null until read. */
  transfers: number | null;
};

/** The HYPE balance among spot balances (`coin` "HYPE"), null when the spot list is not read yet. */
export function gasHypeOf(spot: readonly { coin: string; total: number }[] | undefined): number | null {
  if (!spot) return null;
  return spot.find((b) => b.coin === 'HYPE')?.total ?? 0;
}

/** Transfers `hype` pays for at TRANSFER_GAS_HYPE each (whole transfers; a float hair under a whole one counts). */
export function transfersCovered(hype: number): number {
  return Math.max(0, Math.floor(hype / TRANSFER_GAS_HYPE + 1e-6));
}

/** Where the account's gas stands: unknown until read, empty at zero, low under GAS_LOW_HYPE, ok above. */
export function gasState(hype: number | null): GasState {
  if (hype === null) return { level: 'unknown', hype: null, transfers: null };
  const level: GasLevel = hype <= 0 ? 'empty' : hype < GAS_LOW_HYPE ? 'low' : 'ok';
  return { level, hype, transfers: transfersCovered(hype) };
}

/** Whether the withdraw flow shows the gas notice: only when the HYPE is known to be short. */
export const gasNeedsTopUp = (state: GasState) => state.level === 'empty' || state.level === 'low';

export type KeyExpiry =
  | { status: 'unknown' }
  | { status: 'missing' }
  | { status: 'live'; expiresAt: number | null; daysLeft: number | null; soon: boolean }
  | { status: 'expired'; expiresAt: number };

/**
 * The API key's state on Hyperliquid from `extraAgents`: not read yet, not registered there (the vault's `setAgent`
 * did not land or the key was pruned), live with its expiry (`validUntil`, ms; null when Hyperliquid gives none), or
 * past it. `agent` is the vault's current key address; `nowMs` the clock to compare against.
 */
export function keyExpiry(
  agents: readonly { address: string; validUntil: number | null }[] | undefined,
  agent: string,
  nowMs: number,
): KeyExpiry {
  if (!agents) return { status: 'unknown' };
  const mine = agents.find((a) => a.address.toLowerCase() === agent.toLowerCase());
  if (!mine) return { status: 'missing' };
  if (mine.validUntil === null) return { status: 'live', expiresAt: null, daysLeft: null, soon: false };
  if (mine.validUntil <= nowMs) return { status: 'expired', expiresAt: mine.validUntil };
  const daysLeft = Math.floor((mine.validUntil - nowMs) / (DAY * 1000));
  return { status: 'live', expiresAt: mine.validUntil, daysLeft, soon: daysLeft < KEY_EXPIRY_WARN_DAYS };
}

/**
 * How long a new trading key is allowed for (seconds): TRADER_TTL_S, but never past the platform's `maxTraderTtl`
 * (OpenVaultOps.setTrader refuses an expiry later than the chain's time plus it), less a margin for the blocks between
 * reading the chain's time and the transaction landing: a day, or half the maximum when that is shorter.
 */
export function traderTtl(siteTtl: number, maxTraderTtl: number | undefined): number {
  if (maxTraderTtl === undefined) return siteTtl;
  return Math.max(0, Math.min(siteTtl, maxTraderTtl - Math.min(DAY, Math.floor(maxTraderTtl / 2))));
}
