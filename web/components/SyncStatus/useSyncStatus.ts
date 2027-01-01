'use client';

import { createContext, useCallback, useContext, useEffect, useId, useMemo, useState } from 'react';

import { configuredSources } from '@/lib/data';
import { useWallClock } from '@/lib/hooks/useNow';
import { mergeInputs, secondsSince, syncStatus, type SyncInput, type SyncStatus as Status } from '@/lib/sync/status';

type Reports = Record<string, SyncInput>;
type Report = (id: string, input: SyncInput | null) => void;

export const ReportContext = createContext<Report>(() => undefined);
export const ReportsContext = createContext<Reports>({});

/** A report as a string, so an input rebuilt on every render only reaches the shell when it says something new. */
export const keyOf = (input: SyncInput) =>
  (['hyperevm', 'hyperliquid', 'indexer'] as const)
    .map((name) => {
      const s = input[name];
      return s ? `${name}:${+s.answered}${+s.fetching}${+s.failed}:${s.updatedAt ?? ''}` : `${name}:-`;
    })
    .concat(`via:${input.via ?? '-'}`)
    .join('|');

/** The reports of every view on the page, and the call each view reports through. */
export function useSyncStatusProvider() {
  const [reports, setReports] = useState<Reports>({});
  const report = useCallback<Report>((id, input) => {
    setReports((current) => {
      if (input === null) {
        if (!(id in current)) return current;
        const next = { ...current };
        delete next[id];
        return next;
      }
      if (current[id] && keyOf(current[id]) === keyOf(input)) return current;
      return { ...current, [id]: input };
    });
  }, []);
  return { report, reports };
}

/**
 * A view says what it reads; the shell's bar shows the page's sync status from every report on it. Call it once per
 * view with the sources it needs (a source the view does not read is left out, so it is not waited for).
 */
export function useSyncReport(input: SyncInput): void {
  const id = useId();
  const report = useContext(ReportContext);
  const key = keyOf(input);
  // `key` stands for the input's content; the object itself is rebuilt every render.
  useEffect(() => {
    report(id, input);
  }, [id, key, report]);
  useEffect(() => () => report(id, null), [id, report]);
}

/**
 * The page's status: every report merged. Before any component has reported (the first render after hydration) the
 * page is taken to be syncing with both parts waiting, so the bar is there from the first paint and leaves once.
 */
export function useSyncStatus(): Status {
  const reports = useContext(ReportsContext);
  return useMemo(() => {
    const inputs = Object.values(reports);
    if (!inputs.length) {
      const waiting = { answered: false, fetching: true, failed: false, updatedAt: null };
      return syncStatus({ hyperevm: waiting, hyperliquid: waiting });
    }
    return syncStatus(mergeInputs(inputs));
  }, [reports]);
}

/** Wall-clock seconds, ticking only while the bar needs an age. */
/** Age of a fetch this browser made (`since`, ms): the shared wall-clock ticker, not the chain's clock. */
function useAge(since: number | null, on: boolean): number | null {
  const now = useWallClock(on ? 1_000 : 60_000);
  return since === null ? null : secondsSince(since, now * 1000);
}

/** The sync bar's state: the page's status, whether the bar shows, and the age of the last answer. */
export function useSyncBar() {
  const status = useSyncStatus();
  const shown = status.phase !== 'synced';
  const age = useAge(status.syncedAt, shown);
  return {
    status,
    shown,
    age,
    stale: status.phase === 'stale',
    direct: status.source === 'direct' && configuredSources.includes('indexer'),
  };
}
