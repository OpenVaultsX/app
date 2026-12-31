import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Address } from 'viem';

import { dropDraft, dropMarket, keepDraft, loadDraft, loadDrafts } from './draftStore';

const ME = '0x1111111111111111111111111111111111111111' as Address;
const VAULT = '0x2222222222222222222222222222222222222222' as Address;
const OTHER = '0x3333333333333333333333333333333333333333' as Address;

let kept: Map<string, string>;
beforeEach(() => {
  kept = new Map();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
  });
  return () => vi.unstubAllGlobals();
});

const draft = { vault: VAULT, name: 'Desk', markets: [0, 1, 2, 3, 4], batches: [[2, 3], [4]] };

describe('draftStore', () => {
  it('keeps a draft’s chosen list per leader until the vault starts', () => {
    keepDraft(ME, draft);
    expect(loadDraft(ME, VAULT)).toEqual(draft);
    expect(loadDraft(OTHER, VAULT)).toBeNull();
    // Kept once: a second creation record of the same vault does not replace it.
    keepDraft(ME, { ...draft, markets: [0] });
    expect(loadDrafts(ME)).toEqual([draft]);
    dropDraft(ME, VAULT);
    expect(loadDrafts(ME)).toEqual([]);
    expect(kept.size).toBe(0);
  });

  it('takes a delisted market off the list and its batch', () => {
    keepDraft(ME, draft);
    dropMarket(ME, VAULT, 4);
    expect(loadDraft(ME, VAULT)).toEqual({ ...draft, markets: [0, 1, 2, 3], batches: [[2, 3]] });
  });

  it('reads nothing it cannot parse', () => {
    keepDraft(ME, draft);
    const [slot] = kept.keys();
    kept.set(slot, 'not json');
    expect(loadDrafts(ME)).toEqual([]);
  });
});
