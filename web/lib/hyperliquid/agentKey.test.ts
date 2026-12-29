import { beforeEach, describe, expect, it, vi } from 'vitest';
import { privateKeyToAccount } from 'viem/accounts';

import { storageNamespace } from '@/lib/storage/keys';

import {
  agentAccount,
  agentStorageKey,
  claimAgentKey,
  keepMadeKey,
  legacyAgentStorageKeys,
  legacyTraderStorageKeys,
  loadAgentKey,
  MADE_KEEP_MS,
  madeStorageKey,
  parseAgentKey,
  readStoredKey,
  saveAgentKey,
  sweepMadeKeys,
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
  get length() {
    return this.map.size;
  }
  key(i: number) {
    return [...this.map.keys()][i] ?? null;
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
    expect(agentStorageKey(999, VAULT, '')).toBe(`openvaults:agent:999:${VAULT.toLowerCase()}`);
    expect(traderStorageKey(999, VAULT, '')).toBe(`openvaults:trader:999:${VAULT.toLowerCase()}`);
    expect(madeStorageKey(999, VAULT, '')).toBe(`openvaults:made:999:${VAULT.toLowerCase()}`);
  });

  it('names the slots the keys had before: the old prefix, and the agent key before chain scoping', () => {
    expect(legacyAgentStorageKeys(999, VAULT, '')).toEqual([
      `hypervaults:agent:999:${VAULT.toLowerCase()}`,
      `hypervaults:agent:${VAULT.toLowerCase()}`,
    ]);
    expect(legacyAgentStorageKeys(999, VAULT, 'app')).toEqual([
      `hypervaults:agent:app:999:${VAULT.toLowerCase()}`,
      `hypervaults:agent:${VAULT.toLowerCase()}`,
    ]);
    expect(legacyTraderStorageKeys(999, VAULT, 'app')).toEqual([
      `hypervaults:trader:app:999:${VAULT.toLowerCase()}`,
      `hypervaults:trader:999:${VAULT.toLowerCase()}`,
    ]);
  });

  it('namespaces by the base path on a shared origin (GitHub Pages)', () => {
    expect(storageNamespace('/app')).toBe('app');
    expect(storageNamespace('/app/')).toBe('app');
    expect(storageNamespace('')).toBe('');
    expect(storageNamespace(undefined)).toBe('');
    expect(agentStorageKey(31337, VAULT, 'app')).toBe(`openvaults:agent:app:31337:${VAULT.toLowerCase()}`);
    expect(traderStorageKey(31337, VAULT, 'app')).toBe(`openvaults:trader:app:31337:${VAULT.toLowerCase()}`);
  });
});

describe('readStoredKey', () => {
  const scoped = agentStorageKey(999, VAULT, '');
  const [prefixed, legacy] = legacyAgentStorageKeys(999, VAULT, '');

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

  it('moves a key from under the old prefix first, and leaves the older name for the next read', () => {
    const storage = new FakeStorage();
    storage.setItem(prefixed, `0x${HEX}`);
    storage.setItem(legacy, `0x${'22'.repeat(32)}`);
    expect(readStoredKey(storage, scoped, prefixed, legacy)).toBe(`0x${HEX}`);
    expect([...storage.map.keys()]).toEqual([legacy, scoped]);
  });

  it('returns null when nothing is stored, and when legacy and current names are the same', () => {
    const storage = new FakeStorage();
    expect(readStoredKey(storage, scoped, legacy)).toBeNull();
    expect(readStoredKey(storage, scoped, scoped)).toBeNull();
  });
});

describe('a key made for a transaction still without a vault', () => {
  const key = parseAgentKey(HEX)!;
  const other = parseAgentKey('22'.repeat(32))!;
  const NOW = 1_800_000_000_000;
  let storage: FakeStorage;
  beforeEach(() => {
    storage = new FakeStorage();
    vi.stubGlobal('localStorage', storage);
    vi.stubGlobal('window', new EventTarget());
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    return () => {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    };
  });
  const madeAt = (agent: `0x${string}`) => JSON.parse(storage.getItem(madeStorageKey(999, agent)) ?? 'null')?.at;

  it('goes to the vault that has registered its address, once', () => {
    keepMadeKey(key);
    expect(loadAgentKey(VAULT)).toBeNull();
    expect(claimAgentKey(VAULT, `0x${'22'.repeat(20)}`)).toBe(false);
    expect(claimAgentKey(VAULT, key.address)).toBe(true);
    expect(loadAgentKey(VAULT)).toEqual(key);
    expect(storage.map.size).toBe(1);
    expect(claimAgentKey(VAULT, key.address)).toBe(false);
  });

  it('is kept with the time it was made, and one kept as bare hex before is given the time it is read', () => {
    keepMadeKey(key);
    expect(madeAt(key.address)).toBe(NOW);
    storage.setItem(madeStorageKey(999, other.address), other.privateKey);
    vi.setSystemTime(NOW + 5_000);
    sweepMadeKeys();
    expect(madeAt(other.address)).toBe(NOW + 5_000);
    expect(claimAgentKey(VAULT, other.address)).toBe(true);
    expect(loadAgentKey(VAULT)).toEqual(other);
  });

  it('is found under the name it had before the prefix changed', () => {
    storage.setItem(`hypervaults:made:999:${key.address.toLowerCase()}`, key.privateKey);
    expect(claimAgentKey(VAULT, key.address)).toBe(true);
    expect(loadAgentKey(VAULT)).toEqual(key);
    expect(storage.map.size).toBe(1);
  });

  it('is swept once its creation is over or a day has passed, and not before', () => {
    keepMadeKey(key);
    keepMadeKey(other);
    sweepMadeKeys();
    expect(storage.map.size).toBe(2);
    sweepMadeKeys([other.address]);
    expect([...storage.map.keys()]).toEqual([madeStorageKey(999, key.address)]);
    vi.setSystemTime(NOW + MADE_KEEP_MS - 1);
    sweepMadeKeys();
    expect(storage.map.size).toBe(1);
    vi.setSystemTime(NOW + MADE_KEEP_MS);
    sweepMadeKeys();
    expect(storage.map.size).toBe(0);
  });

  it('is brought under its new name by a sweep, given a day from then, and the vaults’ own keys are left alone', () => {
    storage.setItem(`hypervaults:made:999:${key.address.toLowerCase()}`, key.privateKey);
    saveAgentKey(VAULT, other);
    vi.setSystemTime(NOW + MADE_KEEP_MS);
    sweepMadeKeys();
    expect([...storage.map.keys()]).toEqual([agentStorageKey(999, VAULT), madeStorageKey(999, key.address)]);
    vi.setSystemTime(NOW + 2 * MADE_KEEP_MS);
    sweepMadeKeys();
    expect([...storage.map.keys()]).toEqual([agentStorageKey(999, VAULT)]);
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
      expect([...storage.map.keys()][0]).toMatch(/^openvaults:agent:\d+:0x/);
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
