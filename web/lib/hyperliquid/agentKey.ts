import type { Address, Hex, LocalAccount } from 'viem';
import { generatePrivateKey, privateKeyToAccount, toAccount } from 'viem/accounts';

import { chain } from '@/lib/config/network';

/**
 * API-wallet keys for trading a vault. The key is generated in the browser and never leaves it: the vault contract
 * only receives the address (vault.setAgent). The key can place and cancel orders for the vault but cannot withdraw.
 *
 * Stored per chain and vault in localStorage. Components hold the key's address only; signing reads the key from
 * storage at the moment of signing (`agentAccount`), so the hex is not in React state, props or the query cache
 * (docs/security/AGENT_KEY_REVIEW.md F3). `loadAgentKey` returns the hex for the export panel alone.
 */

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/**
 * On GitHub Pages every site of the organisation shares one origin (and so one localStorage); the base path tells
 * them apart in the key's name. It separates sites, it does not hide the key from them (AGENT_KEY_REVIEW F1).
 */
export const storageNamespace = (basePath: string | undefined = process.env.NEXT_PUBLIC_BASE_PATH): string =>
  (basePath ?? '').replace(/^\/+|\/+$/g, '');

const prefixed = (kind: 'agent' | 'trader' | 'made', namespace: string) =>
  `hypervaults:${kind}:${namespace ? `${namespace}:` : ''}`;

/** `hypervaults:agent:[<namespace>:]<chainId>:<vault>`. */
export const agentStorageKey = (chainId: number, vault: Address, namespace = storageNamespace()) =>
  `${prefixed('agent', namespace)}${chainId}:${vault.toLowerCase()}`;

/** `hypervaults:made:[<namespace>:]<chainId>:<the key's own address>`: a key no vault is known to have yet. */
export const madeStorageKey = (chainId: number, agent: Address, namespace = storageNamespace()) =>
  `${prefixed('made', namespace)}${chainId}:${agent.toLowerCase()}`;

/** Before chain scoping the key was `hypervaults:agent:<vault>`; read once and moved (AGENT_KEY_REVIEW F9). */
export const legacyAgentStorageKey = (vault: Address) => `hypervaults:agent:${vault.toLowerCase()}`;

/** `hypervaults:trader:[<namespace>:]<chainId>:<vault>` (strict mode's key, lib/hooks/useTraderKey.ts). */
export const traderStorageKey = (chainId: number, vault: Address, namespace = storageNamespace()) =>
  `${prefixed('trader', namespace)}${chainId}:${vault.toLowerCase()}`;

/** The trader key's name before the namespace: the same as today's when there is none. */
export const legacyTraderStorageKey = (chainId: number, vault: Address) =>
  `hypervaults:trader:${chainId}:${vault.toLowerCase()}`;

/**
 * The stored hex under `key`, or the one under `legacyKey` moved to `key` (one-time migration: the old slot is
 * removed). Null when neither holds a key.
 */
export function readStoredKey(storage: StorageLike, key: string, legacyKey: string): Hex | null {
  const current = storage.getItem(key);
  if (current) return current as Hex;
  if (legacyKey === key) return null;
  const legacy = storage.getItem(legacyKey);
  if (!legacy) return null;
  storage.setItem(key, legacy);
  storage.removeItem(legacyKey);
  return legacy as Hex;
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
    const privateKey = readStoredKey(localStorage, agentStorageKey(chain.id, vault), legacyAgentStorageKey(vault));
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
 * Keeps a key made here before the wallet is asked to register it. The transaction may be mined with this page gone,
 * and nobody else has the key (AGENT_KEY_REVIEW F8). Its vault gets it by the address it has registered: `claimAgentKey`.
 */
export function keepMadeKey(key: AgentKey): void {
  try {
    localStorage.setItem(madeStorageKey(chain.id, key.address), key.privateKey);
  } catch {
    // This browser keeps nothing, so the vault will be offered another key.
  }
}

/** Forgets a key that no vault will have. */
export function dropMadeKey(agent: Address): void {
  try {
    localStorage.removeItem(madeStorageKey(chain.id, agent));
  } catch {
    // Nothing was kept.
  }
}

/** Gives the vault the key made here under the address it has registered; false when there is none. */
export function claimAgentKey(vault: Address, agent: Address): boolean {
  try {
    const made = madeStorageKey(chain.id, agent);
    const privateKey = localStorage.getItem(made) as Hex | null;
    if (!privateKey) return false;
    // Out of its old place first: storage that is nearly full has no room for both.
    localStorage.removeItem(made);
    try {
      saveAgentKey(vault, { privateKey, address: agent });
    } catch (cause) {
      localStorage.setItem(made, privateKey);
      throw cause;
    }
    return true;
  } catch {
    return false;
  }
}
