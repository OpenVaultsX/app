import type { Address } from 'viem';
import { z } from 'zod';

import { chain } from '@/lib/config/network';
import { storageKey } from '@/lib/storage/keys';
import { sameAddress } from '@/lib/utils/address';

import { withoutMarket } from './draftPlan';

const address = z.custom<Address>((value) => typeof value === 'string' && /^0x[0-9a-fA-F]{40}$/.test(value));
const assets = z.array(z.number().int().min(0));

const planSchema = z.object({
  vault: address,
  name: z.string(),
  /** The whole list the leader chose, in order: what "58 of 82" counts. */
  markets: assets,
  /** The `listMarkets` calls after the creation (lib/create/draftPlan), in order. */
  batches: z.array(assets),
});

/** A draft's market list as chosen in this browser, kept until the vault starts: the chain knows what is listed, not
 *  what is still to come. */
export type StoredDraft = z.infer<typeof planSchema>;

/** No deadline: a draft waits for its leader as long as it takes (no timers). */
const slot = (leader: Address) => storageKey('draft-vault', chain.id, leader);
const memory = new Map<string, StoredDraft[]>();

function read(leader: Address): StoredDraft[] {
  const held = memory.get(slot(leader));
  if (held) return held;
  try {
    return z.array(planSchema).parse(JSON.parse(localStorage.getItem(slot(leader)) ?? '[]'));
  } catch {
    // Storage blocked, or not ours to read.
    return [];
  }
}

function write(leader: Address, list: StoredDraft[]): void {
  try {
    if (list.length) localStorage.setItem(slot(leader), JSON.stringify(list));
    else localStorage.removeItem(slot(leader));
    memory.delete(slot(leader));
  } catch {
    memory.set(slot(leader), list);
  }
}

/** The leader's drafts with a list kept here. */
export const loadDrafts = (leader: Address): StoredDraft[] => read(leader);

export const loadDraft = (leader: Address, vault: Address): StoredDraft | null =>
  read(leader).find((draft) => sameAddress(draft.vault, vault)) ?? null;

/** Kept once the vault is there; one kept before for the same vault keeps its place. */
export function keepDraft(leader: Address, draft: StoredDraft): void {
  if (loadDraft(leader, draft.vault)) return;
  write(leader, [...read(leader), draft]);
}

/** The vault started: nothing is left to list. */
export const dropDraft = (leader: Address, vault: Address): void =>
  write(
    leader,
    read(leader).filter((draft) => !sameAddress(draft.vault, vault)),
  );

/** The platform no longer allows `asset`: it leaves the list and its batch. */
export function dropMarket(leader: Address, vault: Address, asset: number): void {
  write(
    leader,
    read(leader).map((draft) =>
      sameAddress(draft.vault, vault)
        ? { ...draft, markets: draft.markets.filter((a) => a !== asset), batches: withoutMarket(draft.batches, asset) }
        : draft,
    ),
  );
}
