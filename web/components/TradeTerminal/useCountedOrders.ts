'use client';

import { useEffect, useState } from 'react';

import type { CountedOrder } from '@/lib/hooks/useReleaseRestingOrders';
import type { TrackedOrder } from '@/lib/vaults/restingOrders';

/**
 * The orders still counted after a cancel or fill, with the seconds until each frees (ticking while any waits), and
 * the release in flight.
 */
export function useCountedOrders(orders: CountedOrder[], onRelease?: (order: TrackedOrder) => Promise<void>) {
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState<string | null>(null);
  const waiting = orders.filter((o) => !o.inBook || o.cancelSent);
  useEffect(() => {
    if (!waiting.length) return;
    const id = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(id);
  }, [waiting.length]);

  return {
    waiting,
    busy,
    /** Seconds until the order frees; null while it is not known. */
    secondsLeft: (o: CountedOrder) => (o.freesAt === null ? null : Math.max(0, Math.ceil((o.freesAt - now) / 1000))),
    release: async (o: CountedOrder) => {
      setBusy(o.cloid);
      try {
        await onRelease?.(o);
      } finally {
        setBusy(null);
      }
    },
  };
}
