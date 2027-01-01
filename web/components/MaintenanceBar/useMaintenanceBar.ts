'use client';

import { useFactoryStatus } from '@/lib/hooks/useFactoryStatus';

/** Shown while the current factory's `creationPaused` is true; not while the chain has not answered. */
export function useMaintenanceBar() {
  const { creationPaused } = useFactoryStatus();
  return { shown: creationPaused };
}
