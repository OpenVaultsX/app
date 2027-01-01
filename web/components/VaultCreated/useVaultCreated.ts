'use client';

import { useEffect, useState } from 'react';
import type { Address } from 'viem';

import { vaultHref } from '@/components/AppShell/appPaths';
import { useProfileForm } from '@/components/ShowcaseEditor/useProfileForm';
import { useRouter } from '@/i18n/routing';
import { useNarrow } from '@/lib/hooks/useNarrow';
import { useRoleSettled } from '@/lib/hooks/useRoleSettled';
import { useShowcaseNumbers } from '@/lib/hooks/useShowcaseNumbers';
import { useVaultContract } from '@/lib/hooks/useVaultContract';
import type { VaultContract } from '@/lib/vaults/contract';
import { useVaultDraft } from '@/lib/hooks/useVaultDraft';
import { useVaultProfile } from '@/lib/hooks/useVaultProfile';
import { useVaultReadiness } from '@/lib/hooks/useVaultReadiness';
import { useVaultStats } from '@/lib/data';
import { newVaultCard } from '@/lib/share/card';
import { toFormValues, type VaultProfile } from '@/lib/types/profile';
import { sameAddress } from '@/lib/utils/address';
import { signaturesLeft } from '@/lib/vaults/setupSteps';
import type { ShowcaseNumbers } from '@/lib/vaults/showcase';

/** The cards of the page that open and close; `more` is the rest of the profile's fields, inside its card. */
export type CardKey = 'signatures' | 'profile' | 'more' | 'look';

/**
 * The created vault's page once it is read: its share card (with the profile being typed), the signatures trading
 * waits for, and which cards are open.
 */
export function useCreated(
  vault: Address,
  details: VaultContract,
  numbers: ShowcaseNumbers,
  profile: VaultProfile | null,
) {
  const narrow = useNarrow();
  const { byAddress, settled } = useVaultStats();
  const readiness = useVaultReadiness(vault, details);
  // A public vault before its leader's start: created, closed to deposits.
  const { draft: isDraft } = useVaultDraft(vault);
  const profileForm = useProfileForm(vault, toFormValues(profile));
  const draft = profileForm.form.watch();

  // Signatures trading waits for: the vault is there and safe, but its leader cannot trade yet.
  const needed = readiness.steps.filter((step) => step.wallet && !step.optional);
  const left = signaturesLeft(needed);

  // On a phone the cards start closed (each says where it stands), except one that waits for the leader, be it only
  // with the switch back from big blocks.
  const waits = readiness.steps.some((step) => step.wallet && !step.done);
  const [touched, setTouched] = useState<Partial<Record<CardKey, boolean>>>({});
  const isOpen = (key: CardKey) =>
    touched[key] ?? (key === 'more' ? false : !narrow || (key === 'signatures' && waits));
  const setOpen = (key: CardKey, open: boolean) => setTouched((now) => ({ ...now, [key]: open }));

  // The list reads a vault a little after it is created; until then the card shows what the contract says.
  const stat = byAddress(vault);
  const card = {
    ...(stat ?? newVaultCard(vault, details, numbers.leaderStake, settled ? 0 : null)),
    profile: { name: draft.name, headline: draft.headline },
  };
  const unsaved = draft.name.trim() !== (profile?.name ?? '') || draft.headline.trim() !== (profile?.headline ?? '');

  return {
    isDraft,
    listed: Boolean(stat),
    card,
    unsaved,
    readiness,
    needed,
    left,
    profileForm,
    isOpen,
    setOpen,
  };
}

/** The created vault, read; anyone but its leader (or a stopped vault) is sent to the vault's own page. */
export function useVaultCreated(vault: Address) {
  const router = useRouter();
  const { details, user, isLoading, error } = useVaultContract(vault);
  const { numbers } = useShowcaseNumbers(vault, details);
  const showcase = useVaultProfile(vault);
  const roleSettled = useRoleSettled();

  const elsewhere =
    roleSettled && details !== null && (details.state.emergency || !sameAddress(user, details.state.leader));
  useEffect(() => {
    if (elsewhere) router.replace(vaultHref({ address: vault, mode: 'public' }));
  }, [elsewhere, router, vault]);

  const read = showcase.profile !== undefined;
  return {
    loading: isLoading || showcase.isLoading || !roleSettled || elsewhere,
    found: !error && Boolean(details) && Boolean(numbers),
    details,
    numbers,
    read,
    profile: showcase.profile ?? null,
    profiles: showcase.available && read,
  };
}
