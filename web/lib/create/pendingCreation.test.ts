import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Address } from 'viem';

import { chain } from '@/lib/config/network';
import { keepMadeKey, MADE_KEEP_MS, madeStorageKey, parseAgentKey, saveAgentKey } from '@/lib/hyperliquid/agentKey';
import { storageKeyIn } from '@/lib/storage/keys';

import { keepPending, loadPending, settledAgents, type PendingCreation } from './pendingCreation';

const ME = '0x1111111111111111111111111111111111111111' as Address;
const VAULT = '0x2222222222222222222222222222222222222222' as Address;
const NOW = 1_800_000_000_000;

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

let storage: FakeStorage;
beforeEach(() => {
  storage = new FakeStorage();
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('window', new EventTarget());
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  return () => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.useRealTimers();
  };
});

const key = parseAgentKey('11'.repeat(32))!;
const asked = (at: number, more: Partial<PendingCreation> = {}): PendingCreation => ({
  name: 'Desk',
  agent: key.address,
  before: 1,
  at,
  ...more,
});

describe('a wallet’s creations', () => {
  it('are found under the name they had before the namespace, once', () => {
    vi.stubEnv('NEXT_PUBLIC_BASE_PATH', '/app');
    storage.setItem(`openvaults:creation:${chain.id}:${ME}`, JSON.stringify([asked(NOW)]));
    expect(loadPending(ME)).toEqual([asked(NOW)]);
    expect([...storage.map.keys()]).toEqual([storageKeyIn('app', 'creation', chain.id, ME)]);
  });

  it('are let go of a day after the wallet was asked, with the keys made for them', () => {
    keepMadeKey(key, NOW);
    keepPending(ME, asked(NOW));
    vi.setSystemTime(NOW + MADE_KEEP_MS - 1);
    expect(loadPending(ME)).toHaveLength(1);
    vi.setSystemTime(NOW + MADE_KEEP_MS);
    expect(loadPending(ME)).toEqual([]);
    expect(storage.map.size).toBe(0);
  });

  it('name the agents whose vault has a key here: those nobody waits for any more', () => {
    const other = parseAgentKey('22'.repeat(32))!;
    keepPending(ME, asked(NOW, { vault: VAULT, over: true }));
    keepPending(ME, asked(NOW + 1, { agent: other.address, vault: '0x3333333333333333333333333333333333333333' }));
    keepPending(ME, asked(NOW + 2, { agent: null, vault: VAULT }));
    keepPending(ME, asked(NOW + 3, { over: true }));
    expect(settledAgents(ME)).toEqual([]);
    saveAgentKey(VAULT, key);
    expect(settledAgents(ME)).toEqual([key.address]);
    expect(storage.getItem(madeStorageKey(chain.id, key.address))).toBeNull();
  });
});
