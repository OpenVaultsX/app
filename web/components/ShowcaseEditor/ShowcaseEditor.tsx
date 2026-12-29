'use client';

import React from 'react';
import clsx from 'clsx';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useTranslations } from 'next-intl';
import type { Address } from 'viem';

import ShowcaseView from '@/components/VaultShowcase/ShowcaseView';
import type { VaultDetails } from '@/lib/hooks/useVault';
import { useVaultProfileActions } from '@/lib/hooks/useVaultProfile';
import {
  ACCENTS,
  MAX_HEADLINE,
  MAX_NAME,
  MAX_PITCH,
  MAX_URL,
  METRICS,
  byteLength,
  profileSchema,
  type ProfileFormValues,
} from '@/lib/types/profile';
import type { ShowcaseNumbers } from '@/lib/vaults/showcase';
import Button from '@/ui/Button/Button';
import Confirm from '@/ui/Confirm/Confirm';
import Input from '@/ui/Input/Input';
import Textarea from '@/ui/Textarea/Textarea';

import styles from './ShowcaseEditor.module.scss';

type Props = {
  vault: Address;
  details: VaultDetails;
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
  const actions = useVaultProfileActions(vault);
  const form = useForm<ProfileFormValues>({
    resolver: zodResolver(profileSchema),
    defaultValues: initial,
    mode: 'onTouched',
  });
  const {
    register,
    handleSubmit,
    watch,
    setValue,
    formState: { errors, isDirty },
  } = form;
  const draft = watch();
  const metrics = draft.metrics;

  const error = (key: keyof ProfileFormValues) => {
    const message = errors[key]?.message;
    return message ? (t.has(`error.${message}`) ? t(`error.${message}`) : t('error.invalid')) : undefined;
  };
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

        <fieldset className={styles.group}>
          <legend>{t('accent')}</legend>
          <div
            className={styles.swatches}
            role="radiogroup"
            aria-label={t('accent')}
          >
            {ACCENTS.map((accent, index) => (
              <button
                key={accent}
                type="button"
                role="radio"
                aria-checked={draft.accent === index}
                className={clsx(styles.swatch, draft.accent === index && styles.swatchOn)}
                data-accent={accent}
                onClick={() => setValue('accent', index, { shouldDirty: true })}
              >
                <span aria-hidden="true" />
                {t(`accentName.${accent}`)}
              </button>
            ))}
          </div>
        </fieldset>

        <fieldset className={styles.group}>
          <legend>{t('featured')}</legend>
          <div className={styles.checks}>
            {METRICS.map((key, bit) => (
              <label
                key={key}
                className={styles.check}
              >
                <input
                  type="checkbox"
                  checked={((metrics >> bit) & 1) === 1}
                  onChange={(event) =>
                    setValue('metrics', event.target.checked ? metrics | (1 << bit) : metrics & ~(1 << bit), {
                      shouldDirty: true,
                    })
                  }
                />
                {t(`metric.${key}`)}
              </label>
            ))}
          </div>
          <p className={styles.hint}>{t('featuredHint')}</p>
        </fieldset>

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
