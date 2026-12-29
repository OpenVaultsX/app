'use client';

import { useCallback, useSyncExternalStore } from 'react';

import { migrateStored } from '@/lib/storage/keys';

/**
 * A small per-browser preference in localStorage, shared by every component that reads it and kept in step across
 * tabs. For conveniences only (a theme, a saved list, a view): pages render without it. What is found under one of
 * `legacyKeys` (the names it had before) is moved to `key` on the first read.
 */
export function createStored<T>(
  key: string,
  fallback: T,
  valid: (value: unknown) => value is T,
  legacyKeys: readonly string[] = [],
) {
  const listeners = new Set<() => void>();
  let cache: { raw: string | null; value: T } | null = null;
  const read = (): T => {
    let raw: string | null = null;
    try {
      raw = migrateStored(localStorage, key, legacyKeys);
    } catch {
      // Storage blocked: the fallback for this visit (or what was set during it).
      return cache?.value ?? fallback;
    }
    if (cache && cache.raw === raw) return cache.value;
    let value = fallback;
    if (raw !== null) {
      try {
        const parsed: unknown = JSON.parse(raw);
        if (valid(parsed)) value = parsed;
      } catch {
        value = fallback;
      }
    }
    cache = { raw, value };
    return value;
  };
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    const onStorage = (event: StorageEvent) => event.key === key && listener();
    window.addEventListener('storage', onStorage);
    return () => {
      listeners.delete(listener);
      window.removeEventListener('storage', onStorage);
    };
  };
  const write = (value: T) => {
    const raw = JSON.stringify(value);
    cache = { raw, value };
    try {
      localStorage.setItem(key, raw);
    } catch {
      // Kept in memory for this visit.
    }
    listeners.forEach((listener) => listener());
  };
  return function useStored(): [T, (value: T) => void] {
    const value = useSyncExternalStore(subscribe, read, () => fallback);
    const set = useCallback((next: T) => write(next), []);
    return [value, set];
  };
}

const isAddressList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string' && /^0x[0-9a-fA-F]{40}$/.test(item));

/** Vaults the visitor saved to watch (lowercase addresses), shown in the sidebar. */
export const useSavedVaults = createStored<string[]>('openvaults:saved-vaults', [], isAddressList);

const isAddressLists = (value: unknown): value is Record<string, string[]> =>
  typeof value === 'object' && value !== null && Object.values(value).every(isAddressList);

/**
 * Vaults each wallet withdrew from on this site (lowercase addresses, keyed by the lowercase wallet), so the portfolio
 * still finds a withdrawal waiting for its USDC once the shares are gone. A convenience: the chain is the record.
 */
export const useWithdrawnVaults = createStored<Record<string, string[]>>(
  'openvaults:withdrawn-vaults',
  {},
  isAddressLists,
);
