import { vaultConstants as V } from '@/lib/contracts/generated/constants';
import type { BookLevel } from '@/lib/hooks/useMarketData';

import { MIN_CLOSE_SLICE } from './math';

/**
 * The "Auto" band of a withdrawal's closes: what the books say the closes would cost now, with room on top. The
 * contract sizes each close as `burned / supply` of the position in whole size units (CoreOrders._closePerp,
 * VaultMath.slice) and of each tracked token balance in whole lots (CoreOrders._sellSpot), skipping slices under
 * the exchange's 10 USD minimum, and prices it off a reference the book cannot move much: a long is sold no lower
 * than max(mark, oracle) × (1 − band), a short bought no higher than min(mark, oracle) × (1 + band), a token sold
 * no lower than the paired perp's oracle × (1 − band) (CoreValuation.spotPriceE8). So the slippage that matters is
 * how far past that reference an IOC of the slice's size walks the book (`walkImpact`), not how far from the mid.
 * Auto = the worst market's impact × AUTO_MULTIPLIER + AUTO_MARGIN_BPS, rounded up to whole bps and clamped to the
 * contract's bounds (`autoBand`). A book that cannot be read, or one too shallow for its slice, gives the
 * conservative AUTO_FALLBACK_BPS instead, and the ticket says why.
 */

/** The contract's bounds of the band (OpenVault.MIN_WITHDRAW_SLIPPAGE_BPS, MAX_WITHDRAW_SLIPPAGE_BPS). */
export const AUTO_MIN_BPS = Number(V.MIN_WITHDRAW_SLIPPAGE_BPS);
export const AUTO_MAX_BPS = Number(V.MAX_WITHDRAW_SLIPPAGE_BPS);
/** Room over the impact the books show now: ×1.5 and 5 bps, for the seconds between the quote and the fills. */
export const AUTO_MULTIPLIER = 1.5;
export const AUTO_MARGIN_BPS = 5;
/** The band Auto falls back to when a book cannot be read or is too shallow for its slice (1%): wide enough for a
 *  thin book, far from the 5% ceiling. */
export const AUTO_FALLBACK_BPS = 100;

/** One close the withdrawal would send, sized as the contract sizes it. */
export type CloseLeg = {
  /** The market's coin key for the book request ("BTC", "xyz:XYZ100", "@107"). */
  key: string;
  /** A sale (a long, a token) takes the bids; a buy (a short) takes the asks. */
  side: 'sell' | 'buy';
  /** Size of the close in coins. */
  size: number;
  /** The contract's reference price for the close (USD per coin). */
  reference: number;
};

/** The contract's slice of a perp position: `burned / supply` of `size` coins in whole size units (10^-szDecimals),
 *  or 0 when its notional at `reference` is under the exchange minimum (then nothing is sent). */
export function perpSlice(input: {
  size: number;
  szDecimals: number;
  burned: bigint;
  supply: bigint;
  reference: number;
}): number {
  if (input.supply <= 0n || input.reference <= 0) return 0;
  const unit = 10 ** input.szDecimals;
  const units = BigInt(Math.round(Math.abs(input.size) * unit));
  const part = Number((units * input.burned) / input.supply) / unit;
  return part * input.reference >= Number(MIN_CLOSE_SLICE) / 1e6 ? part : 0;
}

/** The contract's slice of a token balance: `burned / supply` of `total` coins rounded down to whole lots
 *  (10^-szDecimals coins), or 0 when its notional at the oracle is under the exchange minimum. */
export function spotSlice(input: {
  total: number;
  szDecimals: number;
  weiDecimals: number;
  burned: bigint;
  supply: bigint;
  reference: number;
}): number {
  if (input.supply <= 0n || input.reference <= 0) return 0;
  const wei = BigInt(Math.round(input.total * 10 ** input.weiDecimals));
  const lot = 10n ** BigInt(input.weiDecimals - input.szDecimals);
  const part = ((wei * input.burned) / input.supply / lot) * lot;
  const coins = Number(part) / 10 ** input.weiDecimals;
  return coins * input.reference >= Number(MIN_CLOSE_SLICE) / 1e6 ? coins : 0;
}

/** The contract's reference for a perp close: the side of mark and oracle worse for the vault. */
export const perpReference = (isLong: boolean, markPx: number, oraclePx: number) =>
  isLong ? Math.max(markPx, oraclePx) : Math.min(markPx, oraclePx);

export type Impact =
  /** How far past the reference the walk ends (a fraction; 0 when the book is better than the reference). */
  | { ok: true; impact: number }
  /** The visible book is smaller than the slice. */
  | { ok: false; reason: 'depth' };

/**
 * The price impact of an IOC of `leg.size` walking `levels` (the side it takes: bids for a sale, best first; asks
 * for a buy), measured against the contract's reference: for a sale (reference − worst fill) / reference, for a
 * buy the mirror; nothing when the worst fill is still better than the reference.
 */
export function walkImpact(leg: Pick<CloseLeg, 'side' | 'size' | 'reference'>, levels: readonly BookLevel[]): Impact {
  let left = leg.size;
  let worst: number | null = null;
  for (const level of levels) {
    if (left <= 0) break;
    if (level.sz <= 0) continue;
    worst = level.px;
    left -= level.sz;
  }
  if (left > 0 || worst === null) return { ok: false, reason: 'depth' };
  const past = leg.side === 'sell' ? leg.reference - worst : worst - leg.reference;
  return { ok: true, impact: Math.max(0, past / leg.reference) };
}

export type AutoBand = {
  /** The band, in bps, within the contract's bounds. */
  bps: number;
  /** `books`: from the books; `none`: nothing to close, the narrowest band; `depth` / `unread`: the fallback. */
  basis: 'books' | 'none' | 'depth' | 'unread';
};

/** Rounds up to whole bps and clamps to [AUTO_MIN_BPS, AUTO_MAX_BPS]. */
const clampBps = (bps: number) => Math.min(AUTO_MAX_BPS, Math.max(AUTO_MIN_BPS, Math.ceil(bps)));

/**
 * The Auto band from each leg's impact (`null`: its book could not be read): the worst impact × AUTO_MULTIPLIER +
 * AUTO_MARGIN_BPS, rounded up and clamped; AUTO_FALLBACK_BPS when any book is unread or too shallow; the narrowest
 * band when there is nothing to close.
 */
export function autoBand(impacts: readonly (Impact | null)[]): AutoBand {
  if (impacts.length === 0) return { bps: AUTO_MIN_BPS, basis: 'none' };
  if (impacts.some((i) => i === null)) return { bps: clampBps(AUTO_FALLBACK_BPS), basis: 'unread' };
  if (impacts.some((i) => i !== null && !i.ok)) return { bps: clampBps(AUTO_FALLBACK_BPS), basis: 'depth' };
  const worst = Math.max(...impacts.map((i) => (i && i.ok ? i.impact : 0)));
  // In tenths of a bp first, so the float product does not round 45 up to 46.
  const worstBps = Math.round(worst * 100_000) / 10;
  return { bps: clampBps(worstBps * AUTO_MULTIPLIER + AUTO_MARGIN_BPS), basis: 'books' };
}
