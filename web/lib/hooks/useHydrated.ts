'use client';

import { useSyncExternalStore } from 'react';

const subscribe = () => () => {};

/**
 * False on the server and while React hydrates the server's HTML, true in every render after that (and at once on
 * pages opened by client navigation, which have nothing to hydrate). What only the browser knows (the wallet wagmi
 * restores from localStorage, data already in the query cache, the clock and the time zone) renders behind it, so the
 * hydrating render matches the server's HTML. React hydrates a Suspense boundary (the vault pages' route) after the
 * shell's effects ran, by which time wagmi has restored the wallet: rendering it there was React error #418.
 */
export function useHydrated(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => true,
    () => false,
  );
}
