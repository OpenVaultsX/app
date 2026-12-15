import { describe, expect, it } from 'vitest';
import { privateKeyToAccount } from 'viem/accounts';

import { TERMS_VERSION } from '@/lib/config/terms';

import { hasValidAcceptance, loadAcceptance, saveAcceptance, termsMessage, termsStorageKey } from './acceptance';

// anvil's well-known test keys: nothing of value lives behind them.
const alice = privateKeyToAccount('0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80');
const bob = privateKeyToAccount('0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d');

/** An in-memory Storage; `broken` throws on every call, as a blocked localStorage does. */
function memoryStorage(broken = false): Storage {
  const map = new Map<string, string>();
  const guard = () => {
    if (broken) throw new Error('SecurityError');
  };
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key) => (guard(), map.get(key) ?? null),
    key: (i) => [...map.keys()][i] ?? null,
    removeItem: (key) => void map.delete(key),
    setItem: (key, value) => (guard(), void map.set(key, value)),
  };
}

async function sign(account = alice, version = TERMS_VERSION) {
  const message = termsMessage(account.address, version);
  return {
    address: account.address,
    version,
    message,
    signature: await account.signMessage({ message }),
    signedAt: '2026-12-14T00:00:00.000Z',
  };
}

describe('termsMessage', () => {
  it('names the version, both pages and the checksummed wallet', () => {
    expect(termsMessage(alice.address.toLowerCase() as `0x${string}`, '2026-12-14')).toBe(
      'OpenVaults Terms of Use, version 2026-12-14. I have read and accept the Terms of Use and the Risk disclosure ' +
        'at https://openvaults.io/terms and /risks. I am not a Restricted Person and I do not use a VPN or other ' +
        'means to hide my location. Wallet: 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266',
    );
  });
});

describe('acceptance storage', () => {
  it('keys by version and lowercased address', () => {
    expect(termsStorageKey('v1', alice.address)).toBe(`hypervaults:terms:v1:${alice.address.toLowerCase()}`);
  });

  it('accepts a stored signature over the current message', async () => {
    const storage = memoryStorage();
    expect(saveAcceptance(await sign(), storage)).toBe(true);
    expect(await hasValidAcceptance(alice.address, TERMS_VERSION, undefined, storage)).toBe(true);
  });

  it('asks again for another wallet or a new version', async () => {
    const storage = memoryStorage();
    saveAcceptance(await sign(), storage);
    expect(await hasValidAcceptance(bob.address, TERMS_VERSION, undefined, storage)).toBe(false);
    expect(await hasValidAcceptance(alice.address, '2027-01-01', undefined, storage)).toBe(false);
  });

  it('rejects a signature by another wallet stored under this one', async () => {
    const storage = memoryStorage();
    const forged = { ...(await sign(bob)), address: alice.address };
    storage.setItem(termsStorageKey(TERMS_VERSION, alice.address), JSON.stringify(forged));
    expect(await hasValidAcceptance(alice.address, TERMS_VERSION, undefined, storage)).toBe(false);
  });

  it('rejects a signature over an older version stored under the new key', async () => {
    const storage = memoryStorage();
    const old = await sign(alice, '2026-01-01');
    storage.setItem(termsStorageKey(TERMS_VERSION, alice.address), JSON.stringify(old));
    expect(await hasValidAcceptance(alice.address, TERMS_VERSION, undefined, storage)).toBe(false);
  });

  it('treats unreadable or broken storage as not accepted', async () => {
    const storage = memoryStorage();
    storage.setItem(termsStorageKey(TERMS_VERSION, alice.address), '{not json');
    expect(loadAcceptance(alice.address, TERMS_VERSION, storage)).toBeNull();
    const broken = memoryStorage(true);
    expect(saveAcceptance(await sign(), broken)).toBe(false);
    expect(await hasValidAcceptance(alice.address, TERMS_VERSION, undefined, broken)).toBe(false);
    expect(await hasValidAcceptance(alice.address, TERMS_VERSION, undefined, undefined)).toBe(false);
  });
});
