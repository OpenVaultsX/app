'use client';

import React from 'react';
import { useTranslations } from 'next-intl';
import type { Address } from 'viem';

import { AccentPicker, FigurePicker } from '@/components/ShowcaseEditor/LookPickers';
import type { ProfileForm } from '@/components/ShowcaseEditor/useProfileForm';
import type { VaultContract } from '@/lib/vaults/contract';
import { accentOf } from '@/lib/types/profile';
import type { ShowcaseNumbers } from '@/lib/vaults/showcase';
import Button from '@/ui/Button/Button';
import Fold from '@/ui/Fold/Fold';
import Input from '@/ui/Input/Input';
import Textarea from '@/ui/Textarea/Textarea';

import LookPreview from './LookPreview';
import { useProfileCards } from './useProfileCards';
import type { CardKey } from './useVaultCreated';
import styles from './VaultCreated.module.scss';

type Props = ProfileForm & {
  vault: Address;
  details: VaultContract;
  numbers: ShowcaseNumbers;
  /** VaultProfiles holds a profile for this vault. */
  exists: boolean;
  isOpen: (key: CardKey) => boolean;
  setOpen: (key: CardKey, open: boolean) => void;
};

/**
 * The leader's public profile and its look as two cards of one form, saved together in one transaction
 * (VaultProfiles.setProfile). A save with a mistake opens the card it is in and puts the cursor there.
 */
const ProfileCards: React.FC<Props> = ({
  vault,
  details,
  numbers,
  exists,
  isOpen,
  setOpen,
  form,
  actions,
  problem,
}) => {
  const t = useTranslations('VaultCreated');
  const te = useTranslations('ShowcaseEditor');
  const vm = useProfileCards({ form, actions, problem }, setOpen);
  const { draft, field } = vm;

  const link = (key: 'x' | 'telegram' | 'discord' | 'website') => (
    <Input
      label={te(`link.${key}`)}
      placeholder={te(`linkPlaceholder.${key}`)}
      inputMode="url"
      {...field(key)}
    />
  );

  return (
    <form
      className={styles.cards}
      onSubmit={vm.submit}
      noValidate
    >
      <Fold
        title={t('profile.title')}
        status={
          exists && !vm.isDirty
            ? t('profile.saved')
            : vm.filled
              ? draft.name.trim() || t('profile.unsaved')
              : t('profile.empty')
        }
        open={isOpen('profile')}
        onOpen={(open) => setOpen('profile', open)}
      >
        <Input
          label={te('name')}
          placeholder={te('namePlaceholder')}
          autoComplete="off"
          {...field('name')}
        />
        <Input
          label={te('headline')}
          placeholder={te('headlinePlaceholder')}
          autoComplete="off"
          {...field('headline')}
        />
        <div className={styles.pair}>
          {link('x')}
          {link('telegram')}
        </div>
        <details
          className={styles.more}
          open={isOpen('more')}
          onToggle={(event) => {
            if (event.currentTarget.open !== isOpen('more')) setOpen('more', event.currentTarget.open);
          }}
        >
          <summary>{t('profile.more')}</summary>
          <div>
            <Textarea
              label={te('pitch')}
              rows={5}
              hint={te('pitchHint')}
              {...field('pitch')}
            />
            <div className={styles.pair}>
              {link('discord')}
              {link('website')}
            </div>
          </div>
        </details>
        <p className={styles.note}>{t('profile.note')}</p>
      </Fold>

      <Fold
        title={t('look.title')}
        status={t(draft.avatar.trim() ? 'look.picture' : 'look.art', {
          accent: te(`accentName.${accentOf(draft.accent)}`),
        })}
        open={isOpen('look')}
        onOpen={(open) => setOpen('look', open)}
      >
        {/* Its ink is painted at the size it has, and Safari gives what is folded no size. */}
        {isOpen('look') ? (
          <LookPreview
            vault={vault}
            details={details}
            profile={draft}
            numbers={numbers}
          />
        ) : null}
        <AccentPicker
          value={draft.accent}
          onChange={vm.setAccent}
        />
        <FigurePicker
          value={draft.metrics}
          onChange={vm.setMetrics}
        />
        <Input
          label={te('avatar')}
          placeholder={te('avatarPlaceholder')}
          inputMode="url"
          hint={te('avatarHint')}
          {...field('avatar')}
        />
      </Fold>

      {vm.isDirty ? (
        <div className={styles.save}>
          <p role={vm.error ? 'alert' : undefined}>{vm.error ?? t('save.dirty')}</p>
          <Button
            type="submit"
            loading={vm.pending}
          >
            {t('save.button')}
          </Button>
        </div>
      ) : null}
    </form>
  );
};

export default ProfileCards;
