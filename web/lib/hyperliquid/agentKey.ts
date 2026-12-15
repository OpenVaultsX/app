import type { Address, Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

/**
 * API-wallet keys for trading a vault. The key is generated in the browser and never leaves it: the vault contract
 * only receives the address (vault.setAgent). The key can place and cancel orders for the vault but cannot withdraw.
 * Stored per vault in localStorage; export it to run a bot with the same key.
 */
const storageKey = (vault: Address) => `hypervaults:agent:${vault.toLowerCase()}`;

export type AgentKey = { privateKey: Hex; address: Address };

export function createAgentKey(): AgentKey {
  const privateKey = generatePrivateKey();
  return { privateKey, address: privateKeyToAccount(privateKey).address };
}

export function loadAgentKey(vault: Address): AgentKey | null {
  try {
    const privateKey = localStorage.getItem(storageKey(vault)) as Hex | null;
    return privateKey ? { privateKey, address: privateKeyToAccount(privateKey).address } : null;
  } catch {
    return null;
  }
}

export function saveAgentKey(vault: Address, key: AgentKey): void {
  localStorage.setItem(storageKey(vault), key.privateKey);
}
