'use client';

import { useTranslations } from 'next-intl';

import { withdrawalFeeBps, type VaultContract } from '@/lib/vaults/contract';
import { DAY } from '@/lib/math/thresholds';
import type { MetricKey } from '@/lib/types/profile';
import {
  formatBps,
  formatPpm,
  formatCompactUsd,
  formatDrawdown,
  formatDuration,
  formatFraction,
  formatSignedFraction,
  formatSignedUsd,
} from '@/lib/utils/format';
import type { ShowcaseNumbers } from '@/lib/vaults/showcase';

type ShowcaseFigure = { value: string; tone?: 'up' | 'down'; note?: string };

const tone = (value: number | null) => (value === null || value === 0 ? undefined : value > 0 ? 'up' : 'down');

/** Whole days as "7 days", anything else as the site's compact duration. */
const lockupText = (seconds: number, days: (count: number) => string) =>
  seconds % DAY === 0 ? days(seconds / DAY) : formatDuration(seconds);

/** How a showcase words each of the vault's figures: on the page itself and wherever a leader sees it before saving. */
export function useShowcaseFigure(details: VaultContract, numbers: ShowcaseNumbers) {
  const t = useTranslations('Showcase');
  return (key: MetricKey): ShowcaseFigure => {
    const n = numbers;
    switch (key) {
      case 'return30d':
        return {
          value: formatSignedFraction(n.return30d, 1),
          tone: tone(n.return30d),
          note:
            n.historyDays !== null && n.historyDays < 30
              ? t('note.young', { days: Math.max(1, Math.round(n.historyDays)) })
              : undefined,
        };
      case 'pnl':
        return { value: n.pnl === null ? '—' : formatSignedUsd(n.pnl, true), tone: tone(n.pnl) };
      case 'value':
        return { value: n.value === null ? '—' : formatCompactUsd(n.value) };
      case 'depositors':
        return { value: n.depositors === null ? '—' : String(n.depositors) };
      case 'leaderStake':
        return {
          value: formatFraction(n.leaderStake),
          note: n.minLeaderShare > 0 ? t('note.minShare', { share: formatFraction(n.minLeaderShare) }) : undefined,
        };
      case 'drawdown':
        return { value: formatDrawdown(n.drawdown) };
      case 'fees': {
        const withdrawalFee = withdrawalFeeBps(details);
        return {
          value: t('value.performance', { fee: formatBps(details.performanceFeeBps) }),
          // The withdrawal fee to the platform only where the vault has one (optional at creation, 0 by default).
          note: t(
            withdrawalFee !== null
              ? details.platformEntryFeePpm > 0
                ? 'note.feesPlatform'
                : 'note.fees'
              : details.platformEntryFeePpm > 0
                ? 'note.feesPlatformNoClose'
                : 'note.feesNoClose',
            {
              entry: formatBps(details.entryFeeBps),
              close: formatBps(withdrawalFee ?? 0),
              platform: formatPpm(details.platformEntryFeePpm),
            },
          ),
        };
      }
      case 'lockup':
        return {
          value:
            details.lockupSeconds > 0
              ? lockupText(details.lockupSeconds, (count) => t('value.days', { count }))
              : t('value.noLockup'),
        };
    }
  };
}
