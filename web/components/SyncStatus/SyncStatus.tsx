'use client';

import React, { createContext, useCallback, useContext, useEffect, useId, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';

import NoticeBar from '@/components/NoticeBar/NoticeBar';
import CheckIcon from '@/ui/CheckIcon/CheckIcon';
import { configuredSources } from '@/lib/data';
import { mergeInputs, secondsSince, syncStatus, type SyncInput, type SyncStatus as Status } from '@/lib/sync/status';

type Reports = Record<string, SyncInput>;
type Report = (id: string, input: SyncInput | null) => void;

const ReportContext = createContext<Report>(() => undefined);
const ReportsContext = createContext<Reports>({});

/** A report as a string, so an input rebuilt on every render only reaches the shell when it says something new. */
const keyOf = (input: SyncInput) =>
  (['hyperevm', 'hyperliquid', 'indexer'] as const)
    .map((name) => {
      const s = input[name];
      return s ? `${name}:${+s.answered}${+s.fetching}${+s.failed}:${s.updatedAt ?? ''}` : `${name}:-`;
    })
    .concat(`via:${input.via ?? '-'}`)
    .join('|');

/** Holds what every component on the page reads (the sidebar, the page itself) for the shell's sync bar. */
export const SyncStatusProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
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
  return (
    <ReportContext.Provider value={report}>
      <ReportsContext.Provider value={reports}>{children}</ReportsContext.Provider>
    </ReportContext.Provider>
  );
};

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
function useAge(since: number | null, on: boolean): number | null {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(id);
  }, [on]);
  return since === null ? null : secondsSince(since, now);
}

/**
 * The sync notice under the top bar: "Syncing with HyperEVM and Hyperliquid…" with the two parts ticking off while a
 * first answer is missing; a warning "Last synced 40 s ago, retrying" when a refresh failed; nothing once everything
 * has answered. When the indexer answered, the line says so and carries its timestamp; when this deployment has an
 * indexer but the page's entities came from the direct reads, the line says that too.
 */
export const SyncBar: React.FC = () => {
  const t = useTranslations('App');
  const status = useSyncStatus();
  const shown = status.phase !== 'synced';
  const age = useAge(status.syncedAt, shown);
  if (!shown) return null;
  const ago = age === null ? null : t('sync.ago', { seconds: age });
  const stale = status.phase === 'stale';
  const direct = status.source === 'direct' && configuredSources.includes('indexer');
  const lead = stale
    ? status.via === 'indexer' && ago
      ? t('sync.staleIndexer', { ago })
      : ago
        ? t('sync.stale', { ago })
        : t('sync.staleNoTime')
    : status.via === 'indexer' && ago
      ? t('sync.viaIndexer', { ago })
      : direct
        ? t('sync.direct')
        : t('sync.syncing');
  return (
    <NoticeBar tone={stale ? 'warning' : 'accent'}>
      <span>{lead}</span>
      {status.parts.map((part) => (
        <span
          key={part.name}
          aria-label={t(`sync.states.${part.state}`)}
        >
          {t(`sync.parts.${part.name}`)}{' '}
          {part.state === 'done' ? <CheckIcon /> : part.state === 'waiting' ? '…' : t('sync.retrying')}
        </span>
      ))}
    </NoticeBar>
  );
};
