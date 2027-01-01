'use client';

import React from 'react';
import { flushSync } from 'react-dom';
import { useTranslations } from 'next-intl';
import type { FieldErrors } from 'react-hook-form';
import type { Address } from 'viem';

import { AccentPicker, FigurePicker } from '@/components/ShowcaseEditor/LookPickers';
import type { ProfileForm } from '@/components/ShowcaseEditor/useProfileForm';
import type { VaultContract } from '@/lib/vaults/contract';
import { accentOf, type ProfileFormValues } from '@/lib/types/profile';
import type { ShowcaseNumbers } from '@/lib/vaults/showcase';
import Button from '@/ui/Button/Button';
import Fold from '@/ui/Fold/Fold';
import Input from '@/ui/Input/Input';
import Textarea from '@/ui/Textarea/Textarea';

import LookPreview from './LookPreview';
import type { CardKey } from './VaultCreated';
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

/** The fields in the order they stand, and what has to be open to see each. */
const FIELDS: readonly [keyof ProfileFormValues, ...CardKey[]][] = [
  ['name', 'profile'],
  ['headline', 'profile'],
  ['x', 'profile'],
  ['telegram', 'profile'],
  ['pitch', 'profile', 'more'],
  ['discord', 'profile', 'more'],
  ['website', 'profile', 'more'],
  ['avatar', 'look'],
];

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
  const {
    register,
    handleSubmit,
    watch,
    setValue,
    reset,
    setFocus,
    formState: { isDirty },
  } = form;
  const draft = watch();
  const filled = FIELDS.some(([key]) => key !== 'avatar' && String(draft[key]).trim());

  // What the registry holds after each save here: the next save sends only what changed since.
  const saved = React.useRef<ProfileFormValues | null>(null);
  const save = async (values: ProfileFormValues) => {
    if (await actions.save(values, saved.current)) {
      saved.current = values;
      reset(values);
    }
  };
  const showMistake = (errors: FieldErrors<ProfileFormValues>) => {
    const wrong = FIELDS.find(([key]) => errors[key]);
    if (!wrong) return;
    const [key, ...cards] = wrong;
    flushSync(() => cards.forEach((card) => setOpen(card, true)));
    setFocus(key);
  };

  /** What every text field of the form shares. */
  const field = (key: (typeof FIELDS)[number][0]) => ({ id: `profile-${key}`, error: problem(key), ...register(key) });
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
      onSubmit={handleSubmit(save, showMistake)}
      noValidate
    >
      <Fold
        title={t('profile.title')}
        status={
          exists && !isDirty
            ? t('profile.saved')
            : filled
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
          onChange={(accent) => setValue('accent', accent, { shouldDirty: true })}
        />
        <FigurePicker
          value={draft.metrics}
          onChange={(metrics) => setValue('metrics', metrics, { shouldDirty: true })}
        />
        <Input
          label={te('avatar')}
          placeholder={te('avatarPlaceholder')}
          inputMode="url"
          hint={te('avatarHint')}
          {...field('avatar')}
        />
      </Fold>

      {isDirty ? (
        <div className={styles.save}>
          <p role={actions.error ? 'alert' : undefined}>{actions.error ?? t('save.dirty')}</p>
          <Button
            type="submit"
            loading={actions.pending}
          >
            {t('save.button')}
          </Button>
        </div>
      ) : null}
    </form>
  );
};

export default ProfileCards;
