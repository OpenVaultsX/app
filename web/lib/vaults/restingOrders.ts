import type { Address } from 'viem';

/**
 * A strict vault counts every resting order that may open a position against its 3x exposure cap until `cancelOrder`
 * releases it by its client order id, filled or not. The terminal remembers the ones this browser placed and
 * releases them once they have left the book.
 */
export type TrackedOrder = { asset: number; cloid: string; placedAt: number; seenOpen: boolean };

/** How long an order may stay out of the book before it counts as gone: the book can lag a placement by seconds. */
export const UNSEEN_GRACE_MS = 120_000;

const storageKey = (vault: Address) => `openvaults:resting:${vault.toLowerCase()}`;

/** Whether an order may open a position and rest, so the vault counts it until it is released. */
export function countsUntilReleased(asset: number, reduceOnly: boolean, tif: 'Gtc' | 'Ioc' | 'Alo'): boolean {
  const perp = asset < 10_000 || asset >= 100_000;
  return perp && !reduceOnly && tif !== 'Ioc';
}

export function readTracked(vault: Address): TrackedOrder[] {
  try {
    const raw = localStorage.getItem(storageKey(vault));
    return raw ? (JSON.parse(raw) as TrackedOrder[]) : [];
  } catch {
    return [];
  }
}

export function writeTracked(vault: Address, orders: TrackedOrder[]): void {
  try {
    localStorage.setItem(storageKey(vault), JSON.stringify(orders));
  } catch {
    // Private mode or blocked storage: the orders are then released by hand (Cancel in the order list).
  }
}

export function track(vault: Address, asset: number, cloid: bigint, now: number): void {
  writeTracked(vault, [...readTracked(vault), { asset, cloid: cloid.toString(), placedAt: now, seenOpen: false }]);
}

/**
 * Splits the tracked orders by the book now: those still open (marked as seen) and those to release, which were
 * seen open and are gone, or never showed within UNSEEN_GRACE_MS.
 */
export function sortTracked(
  tracked: TrackedOrder[],
  openCloids: Set<string>,
  now: number,
): { keep: TrackedOrder[]; release: TrackedOrder[] } {
  const keep: TrackedOrder[] = [];
  const release: TrackedOrder[] = [];
  for (const order of tracked) {
    if (openCloids.has(order.cloid)) keep.push({ ...order, seenOpen: true });
    else if (order.seenOpen || now - order.placedAt > UNSEEN_GRACE_MS) release.push(order);
    else keep.push(order);
  }
  return { keep, release };
}
