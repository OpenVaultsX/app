import type { Address, Hex } from 'viem';
import { z } from 'zod';

import { chain } from '@/lib/config/network';

/** A 0x value of so many bytes. */
const hex = (bytes: number) =>
  z.custom<Hex>((value) => typeof value === 'string' && new RegExp(`^0x[0-9a-fA-F]{${bytes * 2}}$`).test(value));

const pendingSchema = z.object({
  name: z.string(),
  /** An API vault: the address of its key. A key made here has a place of its own (keepMadeKey in agentKey.ts). */
  agent: hex(20).nullable(),
  /** How many vaults the factory had before: this one is among those after. */
  before: z.number(),
  /** When the wallet was asked, in milliseconds; also what tells one creation from another. */
  at: z.number(),
  /** Its transaction, once the wallet has sent it and a page was there to hear so, and when that was. */
  hash: hex(32).optional(),
  sentAt: z.number().optional(),
  /** The vault, once it is there. */
  vault: hex(20).optional(),
  /** Nobody waits for it any more, so the wallet may be asked for another. With a vault, its own page has taken over.
   *  Without one, the wallet answered with an error, the leader says it has no such request, or the network never heard
   *  of the transaction: any of these can be wrong, so its vault is still looked for. */
  over: z.boolean().optional(),
});

/** A creation the wallet was asked for. */
export type PendingCreation = z.infer<typeof pendingSchema>;

/** What has not become a vault a day after the wallet was asked will not any more. */
const KEEP_MS = 24 * 60 * 60_000;

/**
 * This browser keeps a wallet's creations for a day, from before the wallet opens: a page reloaded or left at any moment
 * goes on with them, where the same vault could otherwise be made twice. Each has an entry of its own, so none takes the
 * place of another whose end nobody knows. Only one that will make no vault goes sooner.
 */
const slot = (from: Address) => `openvaults:creation:${chain.id}:${from.toLowerCase()}`;

/** Where they are in a browser that keeps nothing: known to this page only. */
const memory = new Map<string, PendingCreation[]>();

function read(from: Address): PendingCreation[] {
  const held = memory.get(slot(from));
  if (held) return held;
  try {
    return z.array(pendingSchema).parse(JSON.parse(localStorage.getItem(slot(from)) ?? '[]'));
  } catch {
    // Storage blocked, or not ours to read.
    return [];
  }
}

function write(from: Address, list: PendingCreation[]): void {
  try {
    if (list.length) localStorage.setItem(slot(from), JSON.stringify(list));
    else localStorage.removeItem(slot(from));
    memory.delete(slot(from));
  } catch {
    memory.set(slot(from), list);
  }
}

/** The wallet's creations, oldest first. */
export const loadPending = (from: Address): PendingCreation[] =>
  read(from).filter(({ at }) => Date.now() - at < KEEP_MS);

export function keepPending(from: Address, pending: PendingCreation): void {
  write(from, [...loadPending(from), pending]);
}

/** Notes what is new of one, unless it was let go of meanwhile. */
export function notePending(from: Address, pending: PendingCreation): void {
  write(
    from,
    loadPending(from).map((kept) => (kept.at === pending.at ? pending : kept)),
  );
}

export function dropPending(from: Address, { at }: Pick<PendingCreation, 'at'>): void {
  write(
    from,
    loadPending(from).filter((pending) => pending.at !== at),
  );
}
