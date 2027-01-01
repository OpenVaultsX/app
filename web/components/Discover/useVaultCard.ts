'use client';

import { useTranslations } from 'next-intl';
import { useAccount } from 'wagmi';

import { vaultHref } from '@/components/AppShell/appPaths';
import { useGapHint } from '@/components/VaultBits/useVaultBits';
import { formatSignedFraction } from '@/lib/utils/format';
import { hasPeriod, heroSeries, isLedBy, PERIOD_FIELD, periodReturn, type Period } from '@/lib/vaults/discover';
import type { VaultStats } from '@/lib/vaults/stats';

type Headline = { value: string; tone?: 'up' | 'dn'; label: string; why?: string };

/** The headline return of a card over `period`: the return, "—" with the adapter's reason when the source gave none,
 *  "New" under the period's days of record, the final result once stopped. */
function useHeadline(period: Period = 'month') {
  const t = useTranslations('Discover');
  const hint = useGapHint();
  return (vault: VaultStats): Headline => {
    if (vault.stopped) return { value: formatSignedFraction(vault.sinceLaunch, 1), tone: 'dn', label: t('card.final') };
    const r = periodReturn(vault, period);
    if (r === null)
      return {
        value: '—',
        tone: undefined,
        label: t(`card.returns.${period}`),
        why: hint(vault, PERIOD_FIELD[period]) ?? t('card.noHistory'),
      };
    if (!hasPeriod(vault, period))
      return {
        value: t('card.new'),
        tone: undefined,
        label: vault.ageDays ? t('card.days', { days: vault.ageDays }) : t('card.noHistory'),
      };
    return {
      value: formatSignedFraction(r, 1),
      tone: r >= 0 ? 'up' : 'dn',
      label: t(`card.returns.${period}`),
    };
  };
}

/** A vault card's headline, whether it is the connected wallet's vault, its page and its chart. */
export function useVaultCard({ vault, period }: { vault: VaultStats; period: Period }) {
  const { address } = useAccount();
  const headline = useHeadline(period)(vault);
  // The chart covers the headline's span (the period, or the whole record once stopped), coloured by its change.
  const shown = heroSeries(vault, period);
  return {
    headline,
    you: isLedBy(vault, address),
    href: vaultHref(vault),
    values: shown.map((p) => p.value),
    times: shown.map((p) => p.time),
  };
}
