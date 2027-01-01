'use client';

import { useState } from 'react';

import type { PlatformFees } from '@/lib/hooks/usePlatformFees';

import { depositExample } from './depositExample';

/** The worked deposit, USD. */
export const DEPOSIT = 10_000;

/** The example settings a leader would pick, and the worked deposit under them with the platform's fees. */
export function useTermsPreview(fees: PlatformFees | null) {
  const [perf, setPerf] = useState(15);
  const [entry, setEntry] = useState(0.1);
  const [close, setClose] = useState(0.2);
  const [skin, setSkin] = useState(18);
  const [lock, setLock] = useState(1);
  const [drawdown, setDrawdown] = useState(12);
  const [ret, setRet] = useState(20);

  const platformEntryPct = (fees?.platformEntryFeePpm ?? 0) / 10_000;
  const platformSharePct = (fees?.platformFeeShareBps ?? 0) / 100;
  const result = depositExample({
    deposit: DEPOSIT,
    platformEntryPct,
    entryPct: entry,
    performancePct: perf,
    platformSharePct,
    closePct: close,
    returnPct: ret,
  });
  return {
    ...{ perf, entry, close, skin, lock, drawdown, ret },
    ...{ setPerf, setEntry, setClose, setSkin, setLock, setDrawdown, setRet },
    platformEntryPct,
    platformSharePct,
    result,
  };
}
