import type { Address } from 'viem';

import { vaultConstants } from '@/lib/contracts/generated/constants';

/**
 * A strict vault counts every resting order that may open a position (perp) or buy a token (spot) until
 * `cancelOrder` releases it by its client order id: a perp one against the vault's exposure cap, both against
 * pruning its market. The contract releases only once the order is PRUNE_FLOOR_BLOCKS blocks and
 * CANCEL_RELEASE_SECONDS old (`cloidPlaced`); an earlier cancel still reaches Hyperliquid but the order stays
 * counted until a cancel past both floors. The terminal remembers the orders this browser placed, shows when each one
 * frees, and sends the releasing cancel itself once the floors have passed.
 */
export type TrackedOrder = {
  asset: number;
  cloid: string;
  /** This computer's clock when placed (ms), for the book's lag. */
  placedAt: number;
  seenOpen: boolean;
  /** The leader cancelled it before the floors: the cancel must be sent again once they pass. */
  cancelSent?: boolean;
};

/** How long an order may stay out of the book before it counts as gone: the book can lag a placement by seconds. */
export const UNSEEN_GRACE_MS = 120_000;

export const RELEASE_BLOCKS = Number(vaultConstants.PRUNE_FLOOR_BLOCKS);
export const RELEASE_SECONDS = Number(vaultConstants.CANCEL_RELEASE_SECONDS);
/** A HyperEVM small block comes about every second (knowledge W9: "30 small blocks are 30 s"). */
export const SECONDS_PER_BLOCK = 1;

const storageKey = (vault: Address) => `openvaults:resting:${vault.toLowerCase()}`;
const usedKey = (vault: Address) => `openvaults:cloids:${vault.toLowerCase()}`;
/** Client ids remembered per vault to never send one twice from this browser (the contract refuses a reuse). */
export const USED_CLOIDS_KEPT = 1_000;

/** Whether an order rests and may open a position or buy a token, so the vault counts it until it is released. */
export function countsUntilReleased(
  asset: number,
  reduceOnly: boolean,
  tif: 'Gtc' | 'Ioc' | 'Alo',
  isBuy: boolean,
): boolean {
  if (tif === 'Ioc') return false;
  const perp = asset < 10_000 || asset >= 100_000;
  return perp ? !reduceOnly : isBuy;
}

/** Whether the order is a perp one (its counted notional is readable as `restingOpenOf`). */
export const isPerpAsset = (asset: number) => asset < 10_000 || asset >= 100_000;

/**
 * Seconds until `cancelOrder` would release an order placed at `placed` (`cloidPlaced`), seen from the chain's latest
 * block `now`: both floors must pass, and blocks are counted at about one a second. 0 once it can be released.
 */
export function secondsUntilRelease(
  placed: { blockNumber: number; timestamp: number },
  now: { blockNumber: number; timestamp: number },
): number {
  const byTime = placed.timestamp + RELEASE_SECONDS - now.timestamp;
  const byBlocks = (placed.blockNumber + RELEASE_BLOCKS - now.blockNumber) * SECONDS_PER_BLOCK;
  return Math.max(0, byTime, byBlocks);
}

/** A fresh, non-zero 128-bit client id that is not in `used`. `random` gives 16 random bytes. */
export function freshCloid(used: ReadonlySet<string>, random: () => Uint8Array): bigint {
  for (;;) {
    const bytes = random();
    const id = BigInt(`0x${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`);
    if (id !== 0n && !used.has(id.toString())) return id;
  }
}

const readList = <T>(key: string): T[] => {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T[]) : [];
  } catch {
    return [];
  }
};

const writeList = (key: string, list: unknown[]) => {
  try {
    localStorage.setItem(key, JSON.stringify(list));
  } catch {
    // Private mode or blocked storage: orders are then released by hand (Cancel, then Release in the terminal).
  }
};

export const readTracked = (vault: Address): TrackedOrder[] => readList<TrackedOrder>(storageKey(vault));
export const writeTracked = (vault: Address, orders: TrackedOrder[]): void => writeList(storageKey(vault), orders);

export function usedCloids(vault: Address): Set<string> {
  return new Set(readList<string>(usedKey(vault)));
}

export function rememberCloid(vault: Address, cloid: bigint): void {
  writeList(usedKey(vault), [...readList<string>(usedKey(vault)), cloid.toString()].slice(-USED_CLOIDS_KEPT));
}

export function track(vault: Address, asset: number, cloid: bigint, now: number): void {
  writeTracked(vault, [...readTracked(vault), { asset, cloid: cloid.toString(), placedAt: now, seenOpen: false }]);
}

/** Marks a tracked order as cancelled by the leader (the cancel went out before the floors, or may have). */
export function markCancelSent(vault: Address, cloid: bigint): void {
  const key = cloid.toString();
  writeTracked(
    vault,
    readTracked(vault).map((o) => (o.cloid === key ? { ...o, cancelSent: true } : o)),
  );
}

/**
 * Splits the tracked orders by the book now: those still resting (marked as seen) and those due a releasing cancel,
 * which left the book (filled or cancelled), never showed within UNSEEN_GRACE_MS, or were cancelled by the leader.
 * Whether the release can go out yet is the floors' question (secondsUntilRelease).
 */
export function sortTracked(
  tracked: TrackedOrder[],
  openCloids: Set<string>,
  now: number,
): { keep: TrackedOrder[]; release: TrackedOrder[] } {
  const keep: TrackedOrder[] = [];
  const release: TrackedOrder[] = [];
  for (const order of tracked) {
    const open = openCloids.has(order.cloid);
    const seen = order.seenOpen || open;
    if (open && !order.cancelSent) keep.push({ ...order, seenOpen: true });
    else if (order.cancelSent || seen || now - order.placedAt > UNSEEN_GRACE_MS)
      release.push({ ...order, seenOpen: seen });
    else keep.push(order);
  }
  return { keep, release };
}
