import type { Address, Hex, LocalAccount } from 'viem';
import { generatePrivateKey, privateKeyToAccount, toAccount } from 'viem/accounts';

import { chain } from '@/lib/config/network';
import { migrateStored, storageKeyIn, storageNamespace } from '@/lib/storage/keys';

/**
 * API-wallet keys for trading a vault. The key is generated in the browser and never leaves it: the vault contract
 * only receives the address (vault.setAgent). The key can place and cancel orders for the vault but cannot withdraw.
 *
 * Stored per chain and vault in localStorage. Components hold the key's address only; signing reads the key from
 * storage at the moment of signing (`agentAccount`), so the hex is not in React state, props or the query cache
 * (docs/security/AGENT_KEY_REVIEW.md F3). `loadAgentKey` returns the hex for the export panel alone.
 */

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** The prefix every key of the site had before lib/storage/keys: read once and moved. */
const OLD_PREFIX = 'hypervaults';
const old = (kind: 'agent' | 'trader' | 'made', namespace: string, ...parts: (string | number)[]) =>
  [OLD_PREFIX, kind, ...(namespace ? [namespace] : []), ...parts.map((part) => String(part).toLowerCase())].join(':');

/** `openvaults:agent:[<namespace>:]<chainId>:<vault>`. */
export const agentStorageKey = (chainId: number, vault: Address, namespace = storageNamespace()) =>
  storageKeyIn(namespace, 'agent', chainId, vault);

/** The agent key's names before: the old prefix, and before chain scoping `hypervaults:agent:<vault>` (F9). */
export const legacyAgentStorageKeys = (chainId: number, vault: Address, namespace = storageNamespace()) => [
  old('agent', namespace, chainId, vault),
  old('agent', '', vault),
];

/** `openvaults:made:[<namespace>:]<chainId>:<the key's own address>`: a key no vault is known to have yet. */
export const madeStorageKey = (chainId: number, agent: Address, namespace = storageNamespace()) =>
  storageKeyIn(namespace, 'made', chainId, agent);

const legacyMadeStorageKey = (chainId: number, agent: Address, namespace = storageNamespace()) =>
  old('made', namespace, chainId, agent);

/** `openvaults:trader:[<namespace>:]<chainId>:<vault>` (strict mode's key, lib/hooks/useTraderKey.ts). */
export const traderStorageKey = (chainId: number, vault: Address, namespace = storageNamespace()) =>
  storageKeyIn(namespace, 'trader', chainId, vault);

/** The trader key's names before: the old prefix, with and without the namespace. */
export const legacyTraderStorageKeys = (chainId: number, vault: Address, namespace = storageNamespace()) => [
  old('trader', namespace, chainId, vault),
  old('trader', '', chainId, vault),
];

/**
 * The stored hex under `key`, or the one under the first of `legacyKeys` that holds one, moved to `key` (one-time
 * migration: the old slot is removed). Null when none holds a key.
 */
export function readStoredKey(storage: StorageLike, key: string, ...legacyKeys: string[]): Hex | null {
  return migrateStored(storage, key, legacyKeys) as Hex | null;
}

export type AgentKey = { privateKey: Hex; address: Address };

export function createAgentKey(): AgentKey {
  const privateKey = generatePrivateKey();
  return { privateKey, address: privateKeyToAccount(privateKey).address };
}

/** A key pasted by the leader (from another browser or a bot): the 32-byte hex, with or without 0x; null if not one. */
export function parseAgentKey(text: string): AgentKey | null {
  const hex = text.trim().replace(/^0x/i, '');
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) return null;
  const privateKey = `0x${hex.toLowerCase()}` as Hex;
  try {
    return { privateKey, address: privateKeyToAccount(privateKey).address };
  } catch {
    return null;
  }
}

/**
 * The key with its hex: for the export panel, which shows it, and for `agentAccount`, which signs with it. Everything
 * else takes `loadAgentAddress`.
 */
export function loadAgentKey(vault: Address): AgentKey | null {
  try {
    const privateKey = readStoredKey(
      localStorage,
      agentStorageKey(chain.id, vault),
      ...legacyAgentStorageKeys(chain.id, vault),
    );
    return privateKey ? { privateKey, address: privateKeyToAccount(privateKey).address } : null;
  } catch {
    return null;
  }
}

/** The address of the key this browser holds for the vault, or null. What components keep. */
export function loadAgentAddress(vault: Address): Address | null {
  return loadAgentKey(vault)?.address ?? null;
}

/**
 * A signer for the vault's key that reads the key from storage when it signs, never before: the hex lives in no
 * closure, state or cache between signatures. Throws at signing time if the key is no longer here.
 */
export function agentAccount(vault: Address, address: Address): LocalAccount {
  const signer = () => {
    const key = loadAgentKey(vault);
    if (!key || key.address.toLowerCase() !== address.toLowerCase())
      throw new Error('The API key is not in this browser');
    return privateKeyToAccount(key.privateKey);
  };
  // async: a missing key is a rejected promise, as a refused signature would be, not a throw into the caller's sync code.
  return toAccount({
    address,
    signMessage: async (args) => signer().signMessage(args),
    signTransaction: async (transaction, options) => signer().signTransaction(transaction, options),
    signTypedData: async (typedData) => signer().signTypedData(typedData),
  });
}

/** Fired on window after a key is saved, so every part of the page that signs with it picks it up. */
export const AGENT_KEY_EVENT = 'openvaults:agent-key';

export function saveAgentKey(vault: Address, key: AgentKey): void {
  localStorage.setItem(agentStorageKey(chain.id, vault), key.privateKey);
  window.dispatchEvent(new CustomEvent(AGENT_KEY_EVENT, { detail: vault.toLowerCase() }));
}

/**
 * A key made here is kept this long at most: what has not become a vault's a day after the wallet was asked will not
 * any more (lib/create/pendingCreation keeps a creation as long).
 */
export const MADE_KEEP_MS = 24 * 60 * 60_000;

/** What the made slot holds: the key and when it was made, so that a sweep knows what is old. */
type Made = { key: Hex; at: number };

const writeMade = (slot: string, made: Made) => localStorage.setItem(slot, JSON.stringify(made));

/** The made key under `slot`, brought up to date: one kept under the old name is moved, one kept as bare hex (before
 *  the time was written) is given the time of reading. Null when there is none. Throws as the storage does. */
function readMade(chainId: number, agent: Address, now: number): { slot: string; made: Made } | null {
  const slot = madeStorageKey(chainId, agent);
  const raw = migrateStored(localStorage, slot, [legacyMadeStorageKey(chainId, agent)]);
  if (!raw) return null;
  if (raw.startsWith('0x')) {
    const made = { key: raw as Hex, at: now };
    writeMade(slot, made);
    return { slot, made };
  }
  const made: unknown = JSON.parse(raw);
  if (typeof made !== 'object' || made === null || !('key' in made) || !('at' in made)) return null;
  return { slot, made: made as Made };
}

/**
 * Keeps a key made here before the wallet is asked to register it. The transaction may be mined with this page gone,
 * and nobody else has the key (AGENT_KEY_REVIEW F8). Its vault gets it by the address it has registered: `claimAgentKey`.
 * Until then `sweepMadeKeys` lets go of it once nobody waits for it.
 */
export function keepMadeKey(key: AgentKey, now = Date.now()): void {
  try {
    writeMade(madeStorageKey(chain.id, key.address), { key: key.privateKey, at: now });
  } catch {
    // This browser keeps nothing, so the vault will be offered another key.
  }
}

/** Forgets a key that no vault will have. */
export function dropMadeKey(agent: Address): void {
  try {
    localStorage.removeItem(madeStorageKey(chain.id, agent));
    localStorage.removeItem(legacyMadeStorageKey(chain.id, agent));
  } catch {
    // Nothing was kept.
  }
}

/** The agents of the keys made here on this chain, under today's name or the old one. */
function madeAgents(): Address[] {
  const namespace = storageNamespace();
  const heads = [storageKeyIn(namespace, 'made', chain.id), old('made', namespace, chain.id)].map((key) => `${key}:`);
  const agents = new Set<Address>();
  for (let i = 0; i < localStorage.length; i++) {
    const name = localStorage.key(i);
    const head = name && heads.find((prefix) => name.startsWith(prefix));
    if (head) agents.add(name.slice(head.length) as Address);
  }
  return [...agents];
}

/**
 * Forgets the keys made here that nobody waits for: those older than MADE_KEEP_MS, and those of `settled`, the agents
 * whose vault has a key in this browser already (lib/create/pendingCreation says which). A key a vault has taken is
 * gone from here already (`claimAgentKey`). Run whenever the create page resumes.
 */
export function sweepMadeKeys(settled: Iterable<Address> = [], now = Date.now()): void {
  try {
    const done = new Set([...settled].map((agent) => agent.toLowerCase()));
    for (const agent of madeAgents()) {
      const kept = readMade(chain.id, agent, now);
      if (!kept || now - kept.made.at >= MADE_KEEP_MS || done.has(agent.toLowerCase())) dropMadeKey(agent);
    }
  } catch {
    // Storage blocked: there is nothing here to sweep.
  }
}

/** Gives the vault the key made here under the address it has registered; false when there is none. */
export function claimAgentKey(vault: Address, agent: Address): boolean {
  try {
    const kept = readMade(chain.id, agent, Date.now());
    if (!kept) return false;
    const { slot, made } = kept;
    // Out of its old place first: storage that is nearly full has no room for both.
    localStorage.removeItem(slot);
    try {
      saveAgentKey(vault, { privateKey: made.key, address: agent });
    } catch (cause) {
      writeMade(slot, made);
      throw cause;
    }
    return true;
  } catch {
    return false;
  }
}
