import { describe, expect, it, vi } from 'vitest';

import { migrateStored, storageKey, storageKeyIn, storageNamespace } from './keys';

const VAULT = '0xAbCdEF0000000000000000000000000000000001';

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

describe('storage keys', () => {
  it('are one prefix, the kind, the namespace when there is one, and the parts in lowercase', () => {
    expect(storageKeyIn('', 'agent', 999, VAULT)).toBe(`openvaults:agent:999:${VAULT.toLowerCase()}`);
    expect(storageKeyIn('app', 'creation', 999, VAULT)).toBe(`openvaults:creation:app:999:${VAULT.toLowerCase()}`);
    expect(storageKeyIn('', 'create-draft', 999)).toBe('openvaults:create-draft:999');
  });

  it('take the namespace from the base path of the build', () => {
    vi.stubEnv('NEXT_PUBLIC_BASE_PATH', '/app/');
    try {
      expect(storageNamespace()).toBe('app');
      expect(storageKey('made', 31337, VAULT)).toBe(`openvaults:made:app:31337:${VAULT.toLowerCase()}`);
    } finally {
      vi.unstubAllEnvs();
    }
    expect(storageKey('made', 31337, VAULT)).toBe(`openvaults:made:31337:${VAULT.toLowerCase()}`);
  });
});

describe('migrateStored', () => {
  it('moves what the first older name holds to the new one, once', () => {
    const storage = new FakeStorage();
    storage.setItem('old-a', 'a');
    storage.setItem('old-b', 'b');
    expect(migrateStored(storage, 'new', ['old-a', 'old-b'])).toBe('a');
    expect([...storage.map]).toEqual([
      ['old-b', 'b'],
      ['new', 'a'],
    ]);
    expect(migrateStored(storage, 'new', ['old-a', 'old-b'])).toBe('a');
  });

  it('leaves what the new name holds, and an older name that is the same name', () => {
    const storage = new FakeStorage();
    storage.setItem('new', 'kept');
    storage.setItem('old', 'older');
    expect(migrateStored(storage, 'new', ['old'])).toBe('kept');
    expect(storage.getItem('old')).toBe('older');
    expect(migrateStored(storage, 'same', ['same'])).toBeNull();
  });
});
