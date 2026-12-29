import { beforeEach, describe, expect, it, vi } from 'vitest';
import { privateKeyToAccount } from 'viem/accounts';

import {
  agentAccount,
  agentStorageKey,
  claimAgentKey,
  keepMadeKey,
  legacyAgentStorageKey,
  legacyTraderStorageKey,
  loadAgentKey,
  parseAgentKey,
  readStoredKey,
  saveAgentKey,
  storageNamespace,
  traderStorageKey,
} from './agentKey';

const HEX = '11'.repeat(32);
const VAULT = '0xAbCdEF0000000000000000000000000000000001' as const;

class FakeStorage {
  map = new Map<string, string>();
  getItem(key: string) {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.map.set(key, value);
  }
  removeItem(key: string) {
    this.map.delete(key);
  }
}

describe('parseAgentKey', () => {
  it('takes the key with or without 0x, any case, with spaces around', () => {
    const address = privateKeyToAccount(`0x${HEX}`).address;
    expect(parseAgentKey(`0x${HEX}`)?.address).toBe(address);
    expect(parseAgentKey(`  ${HEX.toUpperCase()} `)?.address).toBe(address);
  });

  it('refuses anything that is not 32 bytes of hex', () => {
    expect(parseAgentKey('')).toBeNull();
    expect(parseAgentKey(HEX.slice(2))).toBeNull();
    expect(parseAgentKey(`0x${HEX}00`)).toBeNull();
    expect(parseAgentKey(`0x${'zz'.repeat(32)}`)).toBeNull();
  });
});

describe('storage keys', () => {
  it('scopes the agent key by chain and lowercases the vault', () => {
    expect(agentStorageKey(999, VAULT, '')).toBe(`hypervaults:agent:999:${VAULT.toLowerCase()}`);
    expect(legacyAgentStorageKey(VAULT)).toBe(`hypervaults:agent:${VAULT.toLowerCase()}`);
    expect(traderStorageKey(999, VAULT, '')).toBe(`hypervaults:trader:999:${VAULT.toLowerCase()}`);
    expect(legacyTraderStorageKey(999, VAULT)).toBe(traderStorageKey(999, VAULT, ''));
  });

  it('namespaces by the base path on a shared origin (GitHub Pages)', () => {
    expect(storageNamespace('/app')).toBe('app');
    expect(storageNamespace('/app/')).toBe('app');
    expect(storageNamespace('')).toBe('');
    expect(storageNamespace(undefined)).toBe('');
    expect(agentStorageKey(31337, VAULT, 'app')).toBe(`hypervaults:agent:app:31337:${VAULT.toLowerCase()}`);
    expect(traderStorageKey(31337, VAULT, 'app')).toBe(`hypervaults:trader:app:31337:${VAULT.toLowerCase()}`);
  });
});

describe('readStoredKey', () => {
  const scoped = agentStorageKey(999, VAULT, '');
  const legacy = legacyAgentStorageKey(VAULT);

  it('returns the scoped key when present and leaves a legacy one alone', () => {
    const storage = new FakeStorage();
    storage.setItem(scoped, `0x${HEX}`);
    storage.setItem(legacy, `0x${'22'.repeat(32)}`);
    expect(readStoredKey(storage, scoped, legacy)).toBe(`0x${HEX}`);
    expect(storage.getItem(legacy)).toBe(`0x${'22'.repeat(32)}`);
  });

  it('moves a legacy key to the scoped slot once', () => {
    const storage = new FakeStorage();
    storage.setItem(legacy, `0x${HEX}`);
    expect(readStoredKey(storage, scoped, legacy)).toBe(`0x${HEX}`);
    expect(storage.getItem(scoped)).toBe(`0x${HEX}`);
    expect(storage.getItem(legacy)).toBeNull();
    // A second read finds the scoped slot and has nothing left to move.
    expect(readStoredKey(storage, scoped, legacy)).toBe(`0x${HEX}`);
    expect([...storage.map.keys()]).toEqual([scoped]);
  });

  it('does not take a legacy key for another chain once scoped keys exist', () => {
    const storage = new FakeStorage();
    storage.setItem(agentStorageKey(998, VAULT, ''), `0x${HEX}`);
    expect(readStoredKey(storage, scoped, legacy)).toBeNull();
  });

  it('returns null when nothing is stored, and when legacy and current names are the same', () => {
    const storage = new FakeStorage();
    expect(readStoredKey(storage, scoped, legacy)).toBeNull();
    expect(readStoredKey(storage, scoped, scoped)).toBeNull();
  });
});

describe('a key made for a transaction still without a vault', () => {
  const key = parseAgentKey(HEX)!;
  let storage: FakeStorage;
  beforeEach(() => {
    storage = new FakeStorage();
    vi.stubGlobal('localStorage', storage);
    vi.stubGlobal('window', new EventTarget());
    return () => vi.unstubAllGlobals();
  });

  it('goes to the vault that has registered its address, once', () => {
    keepMadeKey(key);
    expect(loadAgentKey(VAULT)).toBeNull();
    expect(claimAgentKey(VAULT, `0x${'22'.repeat(20)}`)).toBe(false);
    expect(claimAgentKey(VAULT, key.address)).toBe(true);
    expect(loadAgentKey(VAULT)).toEqual(key);
    expect(storage.map.size).toBe(1);
    expect(claimAgentKey(VAULT, key.address)).toBe(false);
  });

  it('is not lost when the browser refuses to store it under the vault', () => {
    keepMadeKey(key);
    const setItem = storage.setItem.bind(storage);
    storage.setItem = (slot, value) => {
      if (slot.includes(':agent:')) throw new Error('QuotaExceededError');
      setItem(slot, value);
    };
    expect(claimAgentKey(VAULT, key.address)).toBe(false);
    storage.setItem = setItem;
    expect(claimAgentKey(VAULT, key.address)).toBe(true);
  });
});

describe('agentAccount', () => {
  const key = `0x${HEX}` as const;
  const address = privateKeyToAccount(key).address;

  it('signs with the stored key, read at signing time, and stops when it is gone', async () => {
    const storage = new FakeStorage();
    Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true });
    Object.defineProperty(globalThis, 'window', { value: new EventTarget(), configurable: true });
    try {
      const account = agentAccount(VAULT, address);
      expect(account.address).toBe(address);
      // Nothing in storage yet: the signer has no key.
      await expect(account.signMessage({ message: 'hi' })).rejects.toThrow(/not in this browser/);
      saveAgentKey(VAULT, { privateKey: key, address });
      expect(storage.map.size).toBe(1);
      expect([...storage.map.keys()][0]).toMatch(/^hypervaults:agent:\d+:0x/);
      const expected = await privateKeyToAccount(key).signMessage({ message: 'hi' });
      expect(await account.signMessage({ message: 'hi' })).toBe(expected);
      // A different key under the vault's name (another browser's) is refused for this address.
      storage.setItem([...storage.map.keys()][0], `0x${'33'.repeat(32)}`);
      await expect(account.signMessage({ message: 'hi' })).rejects.toThrow(/not in this browser/);
    } finally {
      Reflect.deleteProperty(globalThis, 'localStorage');
      Reflect.deleteProperty(globalThis, 'window');
    }
  });

  it('is what the Hyperliquid SDK takes as a viem account: one-argument signTypedData and an address', () => {
    const account = agentAccount(VAULT, address);
    expect(account.signTypedData.length).toBe(1);
    expect(typeof account.address).toBe('string');
    expect(account.type).toBe('local');
  });
});
