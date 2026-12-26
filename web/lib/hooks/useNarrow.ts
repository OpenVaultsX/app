'use client';

import { useSyncExternalStore } from 'react';

/** Below this width the app is laid out for phones (bottom tabs, the swipe deck); AppShell's breakpoint. */
export const NARROW_QUERY = '(max-width: 899px)';

const subscribe = (listener: () => void) => {
  const query = window.matchMedia(NARROW_QUERY);
  query.addEventListener('change', listener);
  return () => query.removeEventListener('change', listener);
};

/** Whether the screen is phone-sized; false on the server and in the first render (the desktop layout). */
export function useNarrow(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(NARROW_QUERY).matches,
    () => false,
  );
}
