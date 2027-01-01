'use client';

import React from 'react';
import { useTranslations } from 'next-intl';
import type { Address } from 'viem';

import { terminalHref } from '@/components/AppShell/appPaths';
import ShareCard from '@/components/ShareCard/ShareCard';
import VaultReadiness from '@/components/VaultReadiness/VaultReadiness';
import { Link } from '@/i18n/routing';
import type { VaultContract } from '@/lib/vaults/contract';
import { titleOf } from '@/lib/share/card';
import type { VaultProfile } from '@/lib/types/profile';
import type { ShowcaseNumbers } from '@/lib/vaults/showcase';
import Fold from '@/ui/Fold/Fold';

import ProfileCards from './ProfileCards';
import { useCreated, useVaultCreated } from './useVaultCreated';
import styles from './VaultCreated.module.scss';

export type { CardKey } from './useVaultCreated';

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
  const { isDraft, card, unsaved, readiness, needed, left, profileForm, isOpen, setOpen, ...vm } = useCreated(
    vault,
    details,
    numbers,
    profile,
  );

  return (
    <div className={styles.page}>
      <section className={styles.share}>
        <header className={styles.head}>
          <h1>{t(isDraft ? 'titleDraft' : 'title', { name: titleOf(card) })}</h1>
          <p>
            {isDraft ? t('draft') : vm.listed ? t('listed') : t('open')}{' '}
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
  const vm = useVaultCreated(vault);
  const { details, numbers } = vm;

  if (vm.loading) return <p className={styles.note}>{t('loading')}</p>;
  if (!vm.found || !details || !numbers) return <p className={styles.note}>{t('notFound')}</p>;
  return (
    <Created
      // The form takes its first values from the profile, so one read later starts it anew.
      key={vm.read ? 'read' : 'unread'}
      vault={vault}
      details={details}
      numbers={numbers}
      profile={vm.profile}
      profiles={vm.profiles}
    />
  );
};

export default VaultCreated;
