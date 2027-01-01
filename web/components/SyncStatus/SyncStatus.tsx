'use client';

import React from 'react';
import { useTranslations } from 'next-intl';

import NoticeBar from '@/components/NoticeBar/NoticeBar';
import CheckIcon from '@/ui/CheckIcon/CheckIcon';

import { ReportContext, ReportsContext, useSyncBar, useSyncStatusProvider } from './useSyncStatus';

// The hooks views call live with the view model; imported from here across the app.
export { useSyncReport, useSyncStatus } from './useSyncStatus';

/** Holds what every component on the page reads (the sidebar, the page itself) for the shell's sync bar. */
export const SyncStatusProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { report, reports } = useSyncStatusProvider();
  return (
    <ReportContext.Provider value={report}>
      <ReportsContext.Provider value={reports}>{children}</ReportsContext.Provider>
    </ReportContext.Provider>
  );
};

/**
 * The sync notice under the top bar: "Syncing with HyperEVM and Hyperliquid…" with the two parts ticking off while a
 * first answer is missing; a warning "Last synced 40 s ago, retrying" when a refresh failed; nothing once everything
 * has answered. When the indexer answered, the line says so and carries its timestamp; when this deployment has an
 * indexer but the page's entities came from the direct reads, the line says that too.
 */
export const SyncBar: React.FC = () => {
  const t = useTranslations('App');
  const { status, shown, age, stale, direct } = useSyncBar();
  if (!shown) return null;
  const ago = age === null ? null : t('sync.ago', { seconds: age });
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
