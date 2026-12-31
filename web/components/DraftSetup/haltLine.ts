import type { useTranslations } from 'next-intl';

import type { DraftHalt, DraftWaits } from '@/lib/hooks/useDraftSetup';

type Translate = ReturnType<typeof useTranslations<'Draft'>>;

/** Why a draft's setup stands still, in a sentence; `label` names a market. */
export function haltLine(t: Translate, halt: DraftHalt, label: (asset: number) => string): string {
  switch (halt.kind) {
    case 'notAllowed':
      return t('halt.notAllowed', { market: label(halt.asset) });
    case 'declined':
      return t('halt.declined');
    case 'failed':
      return t('halt.failed', { reason: halt.reason });
  }
}

/** What the setup waits for, in a few words. */
export const waitsLine = (t: Translate, waits: DraftWaits): string => t(`waits.${waits}`);
