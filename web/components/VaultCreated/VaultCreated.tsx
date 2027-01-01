'use client';

import React, { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import type { Address } from 'viem';

import { terminalHref, vaultHref } from '@/components/AppShell/appPaths';
import ShareCard from '@/components/ShareCard/ShareCard';
import { useProfileForm } from '@/components/ShowcaseEditor/useProfileForm';
import VaultReadiness from '@/components/VaultReadiness/VaultReadiness';
import { Link, useRouter } from '@/i18n/routing';
import { useNarrow } from '@/lib/hooks/useNarrow';
import { useRoleSettled } from '@/lib/hooks/useRoleSettled';
import { useShowcaseNumbers } from '@/lib/hooks/useShowcaseNumbers';
import { useVaultContract } from '@/lib/hooks/useVaultContract';
import type { VaultContract } from '@/lib/vaults/contract';
import { useVaultDraft } from '@/lib/hooks/useVaultDraft';
import { useVaultProfile } from '@/lib/hooks/useVaultProfile';
import { useVaultReadiness } from '@/lib/hooks/useVaultReadiness';
import { useVaultStats } from '@/lib/hooks/useVaultStats';
import { newVaultCard, titleOf } from '@/lib/share/card';
import { toFormValues, type VaultProfile } from '@/lib/types/profile';
import { sameAddress } from '@/lib/utils/address';
import { signaturesLeft } from '@/lib/vaults/setupSteps';
import type { ShowcaseNumbers } from '@/lib/vaults/showcase';
import Fold from '@/ui/Fold/Fold';

import ProfileCards from './ProfileCards';
import styles from './VaultCreated.module.scss';

/** The cards of the page that open and close; `more` is the rest of the profile's fields, inside its card. */
export type CardKey = 'signatures' | 'profile' | 'more' | 'look';

type CreatedProps = {
  vault: Address;
  details: VaultContract;
  numbers: ShowcaseNumbers;
  profile: VaultProfile | null;
  /** VaultProfiles is deployed on this network and could be read: saving writes the whole profile, so it must be known
   *  what is there. */
  profiles: boolean;
};

const Created: React.FC<CreatedProps> = ({ vault, details, numbers, profile, profiles }) => {
  const t = useTranslations('VaultCreated');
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

  return (
    <div className={styles.page}>
      <section className={styles.share}>
        <header className={styles.head}>
          <h1>{t(isDraft ? 'titleDraft' : 'title', { name: titleOf(card) })}</h1>
          <p>
            {isDraft ? t('draft') : stat ? t('listed') : t('open')}{' '}
            {left > 0 && !isDraft ? t('left', { count: left }) : null}
          </p>
        </header>
        <ShareCard
          vault={card}
          note={unsaved ? t('linkNote') : null}
        />
      </section>
      <div className={styles.cards}>
        <Fold
          title={t('signatures.title')}
          status={
            readiness.loading
              ? t('signatures.checking')
              : left > 0
                ? t('signatures.left', { left, total: needed.length })
                : t('signatures.signed', { total: needed.length })
          }
          warn={left > 0}
          open={isOpen('signatures')}
          onOpen={(open) => setOpen('signatures', open)}
        >
          {readiness.loading ? null : (
            <VaultReadiness
              vault={vault}
              details={details}
              steps={readiness.steps}
              isLeader
              bare
            />
          )}
        </Fold>
        {profiles ? (
          <ProfileCards
            vault={vault}
            details={details}
            numbers={numbers}
            exists={profile !== null}
            {...profileForm}
            isOpen={isOpen}
            setOpen={setOpen}
          />
        ) : null}
        <Link
          href={terminalHref(vault)}
          className={styles.trade}
        >
          <strong>{t('trade.title')}</strong>
          <span>{t('trade.note')}</span>
        </Link>
      </div>
    </div>
  );
};

/**
 * Where creating a vault ends (/vault/<address>/created): the vault is live, here is its picture to post, what is
 * left to sign, and the public profile and look to fill in, saved together in one transaction. For its leader; a link
 * to it opens the vault's own page for anyone else.
 */
const VaultCreated: React.FC<{ vault: Address }> = ({ vault }) => {
  const t = useTranslations('VaultCreated');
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

  if (isLoading || showcase.isLoading || !roleSettled || elsewhere)
    return <p className={styles.note}>{t('loading')}</p>;
  if (error || !details || !numbers) return <p className={styles.note}>{t('notFound')}</p>;
  const read = showcase.profile !== undefined;
  return (
    <Created
      // The form takes its first values from the profile, so one read later starts it anew.
      key={read ? 'read' : 'unread'}
      vault={vault}
      details={details}
      numbers={numbers}
      profile={showcase.profile ?? null}
      profiles={showcase.available && read}
    />
  );
};

export default VaultCreated;
