'use client';

import React from 'react';
import { useTranslations } from 'next-intl';
import type { Address } from 'viem';

import ShowcaseView from '@/components/VaultShowcase/ShowcaseView';
import type { VaultContract } from '@/lib/vaults/contract';
import { MAX_HEADLINE, MAX_NAME, MAX_PITCH, MAX_URL, byteLength, type ProfileFormValues } from '@/lib/types/profile';
import type { ShowcaseNumbers } from '@/lib/vaults/showcase';
import Button from '@/ui/Button/Button';
import Confirm from '@/ui/Confirm/Confirm';
import Input from '@/ui/Input/Input';
import Textarea from '@/ui/Textarea/Textarea';

import { AccentPicker, FigurePicker } from './LookPickers';
import styles from './ShowcaseEditor.module.scss';
import { useProfileForm } from './useProfileForm';

type Props = {
  vault: Address;
  details: VaultContract;
  /** The saved profile as form values, or an empty one. */
  initial: ProfileFormValues;
  /** Whether the registry holds a profile for this vault (Remove is offered; a save sends only what changed). */
  exists: boolean;
  numbers: ShowcaseNumbers;
  depositsClosed: boolean;
  onDone: () => void;
};

const LINK_FIELDS = ['x', 'telegram', 'discord', 'website'] as const;

/** The leader's form for the showcase, with the page itself as the live preview. A save writes only the fields that changed. */
const ShowcaseEditor: React.FC<Props> = ({ vault, details, initial, exists, numbers, depositsClosed, onDone }) => {
  const t = useTranslations('ShowcaseEditor');
  const { form, actions, problem: error } = useProfileForm(vault, initial);
  const {
    register,
    handleSubmit,
    watch,
    setValue,
    formState: { isDirty },
  } = form;
  const draft = watch();
  const bytes = (value: string, max: number) => t('bytes', { used: byteLength(value ?? ''), max });

  const onSubmit = async (values: ProfileFormValues) => {
    if (await actions.save(values, exists ? initial : null)) onDone();
  };

  return (
    <div className={styles.editor}>
      <form
        className={styles.form}
        onSubmit={handleSubmit(onSubmit)}
        noValidate
      >
        <header className={styles.head}>
          <h1>{exists ? t('titleEdit') : t('titleNew')}</h1>
          <p className={styles.lead}>{t('lead')}</p>
        </header>

        <section
          className={styles.public}
          aria-label={t('public.title')}
        >
          <strong>{t('public.title')}</strong>
          <ul>
            <li>{t('public.chain')}</li>
            <li>{t('public.history')}</li>
            <li>{t('public.figures')}</li>
            <li>{t('public.gas')}</li>
          </ul>
        </section>

        <Input
          id="showcase-name"
          label={t('name')}
          placeholder={t('namePlaceholder')}
          error={error('name')}
          hint={bytes(draft.name, MAX_NAME)}
          {...register('name')}
        />
        <Input
          id="showcase-headline"
          label={t('headline')}
          placeholder={t('headlinePlaceholder')}
          error={error('headline')}
          hint={bytes(draft.headline, MAX_HEADLINE)}
          {...register('headline')}
        />
        <Textarea
          id="showcase-pitch"
          label={t('pitch')}
          rows={10}
          error={error('pitch')}
          hint={`${bytes(draft.pitch, MAX_PITCH)}. ${t('pitchHint')}`}
          {...register('pitch')}
        />

        <fieldset className={styles.group}>
          <legend>{t('links')}</legend>
          {LINK_FIELDS.map((key) => (
            <Input
              key={key}
              id={`showcase-${key}`}
              label={t(`link.${key}`)}
              placeholder={t(`linkPlaceholder.${key}`)}
              inputMode="url"
              error={error(key)}
              {...register(key)}
            />
          ))}
          <p className={styles.hint}>{t('linksHint', { max: MAX_URL })}</p>
        </fieldset>

        <Input
          id="showcase-avatar"
          label={t('avatar')}
          placeholder={t('avatarPlaceholder')}
          inputMode="url"
          error={error('avatar')}
          hint={t('avatarHint')}
          {...register('avatar')}
        />

        <AccentPicker
          value={draft.accent}
          onChange={(accent) => setValue('accent', accent, { shouldDirty: true })}
        />
        <div className={styles.group}>
          <FigurePicker
            value={draft.metrics}
            onChange={(metrics) => setValue('metrics', metrics, { shouldDirty: true })}
          />
          <p className={styles.hint}>{t('featuredHint')}</p>
        </div>

        {actions.error ? <p className={styles.error}>{actions.error}</p> : null}

        <div className={styles.buttons}>
          <Button
            type="submit"
            loading={actions.pending}
            disabled={exists && !isDirty}
          >
            {t('save')}
          </Button>
          <Button
            theme="secondary"
            onClick={onDone}
            disabled={actions.pending}
          >
            {t('cancel')}
          </Button>
          {exists ? (
            <Confirm
              title={t('remove.title')}
              points={[t('remove.page'), t('remove.history')]}
              confirmLabel={t('remove.confirm')}
              cancelLabel={t('cancel')}
              tone="danger"
              onConfirm={async () => {
                if (await actions.clear()) onDone();
              }}
              trigger={(open) => (
                <Button
                  theme="danger"
                  onClick={open}
                  disabled={actions.pending}
                  className={styles.remove}
                >
                  {t('remove.button')}
                </Button>
              )}
            />
          ) : null}
        </div>
      </form>

      <section
        className={styles.preview}
        aria-label={t('preview')}
      >
        <span className={styles.previewLabel}>{t('preview')}</span>
        <ShowcaseView
          vault={vault}
          details={details}
          profile={{ ...draft, name: draft.name.trim() }}
          numbers={numbers}
          depositsClosed={depositsClosed}
          preview
        />
      </section>
    </div>
  );
};

export default ShowcaseEditor;
