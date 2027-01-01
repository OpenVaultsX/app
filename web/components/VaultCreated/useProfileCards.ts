'use client';

import { useRef } from 'react';
import { flushSync } from 'react-dom';
import type { FieldErrors } from 'react-hook-form';

import type { ProfileForm } from '@/components/ShowcaseEditor/useProfileForm';
import type { ProfileFormValues } from '@/lib/types/profile';

import type { CardKey } from './useVaultCreated';

/** The fields in the order they stand, and what has to be open to see each. */
export const FIELDS: readonly [keyof ProfileFormValues, ...CardKey[]][] = [
  ['name', 'profile'],
  ['headline', 'profile'],
  ['x', 'profile'],
  ['telegram', 'profile'],
  ['pitch', 'profile', 'more'],
  ['discord', 'profile', 'more'],
  ['website', 'profile', 'more'],
  ['avatar', 'look'],
];

/** The profile form as the two cards use it: what is filled, the save of what changed, the way to a mistake. */
export function useProfileCards(
  { form, actions, problem }: ProfileForm,
  setOpen: (key: CardKey, open: boolean) => void,
) {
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
  const saved = useRef<ProfileFormValues | null>(null);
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

  return {
    draft,
    filled,
    isDirty,
    pending: actions.pending,
    error: actions.error,
    /** What every text field of the form shares. */
    field: (key: (typeof FIELDS)[number][0]) => ({ id: `profile-${key}`, error: problem(key), ...register(key) }),
    submit: handleSubmit(save, showMistake),
    setAccent: (accent: ProfileFormValues['accent']) => setValue('accent', accent, { shouldDirty: true }),
    setMetrics: (metrics: ProfileFormValues['metrics']) => setValue('metrics', metrics, { shouldDirty: true }),
  };
}
