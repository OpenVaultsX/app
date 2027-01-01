'use client';

import type React from 'react';
import { useTranslations } from 'next-intl';

import { useSavedVaults } from '@/lib/hooks/useStored';
import { gapOf, type GapField, type VaultStats } from '@/lib/vaults/stats';

/** Why a figure shows "—": the adapter's reason as a sentence (for a `title` or a note), undefined when the figure is
 *  there or no reason is known. */
export function useGapHint() {
  const t = useTranslations('VaultBits');
  return (vault: Pick<VaultStats, 'gaps'> & Partial<VaultStats>, field: GapField): string | undefined => {
    const reason = gapOf(vault, field);
    return reason ? t(`gap.${reason}`) : undefined;
  };
}

/** Why a vault is not open for deposits, as a sentence for a tooltip. */
export function useDepositReason() {
  const t = useTranslations('VaultBits');
  return (vault: Pick<VaultStats, 'depositReason'>): string | undefined =>
    vault.depositReason ? t(`deposit.reason.${vault.depositReason}`) : undefined;
}

/** Whether the vault is saved for watching in the sidebar, and the click that saves or forgets it. */
export function useSaveButton(vault: Pick<VaultStats, 'address'>) {
  const [saved, setSaved] = useSavedVaults();
  const key = vault.address.toLowerCase();
  const on = saved.includes(key);
  return {
    on,
    toggle: (event: React.MouseEvent) => {
      event.stopPropagation();
      setSaved(on ? saved.filter((a) => a !== key) : [...saved, key]);
    },
  };
}
