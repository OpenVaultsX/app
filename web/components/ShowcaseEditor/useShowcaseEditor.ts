'use client';

import type { Address } from 'viem';

import type { ProfileFormValues } from '@/lib/types/profile';

import { useProfileForm } from './useProfileForm';

/** The showcase form as the editor uses it: the draft for the preview, the save of what changed, the removal. */
export function useShowcaseEditor(vault: Address, initial: ProfileFormValues, exists: boolean, onDone: () => void) {
  const { form, actions, problem: error } = useProfileForm(vault, initial);
  const {
    register,
    handleSubmit,
    watch,
    setValue,
    formState: { isDirty },
  } = form;
  const draft = watch();

  const onSubmit = async (values: ProfileFormValues) => {
    if (await actions.save(values, exists ? initial : null)) onDone();
  };

  return {
    register,
    draft,
    error,
    isDirty,
    pending: actions.pending,
    saveError: actions.error,
    submit: handleSubmit(onSubmit),
    setAccent: (accent: ProfileFormValues['accent']) => setValue('accent', accent, { shouldDirty: true }),
    setMetrics: (metrics: ProfileFormValues['metrics']) => setValue('metrics', metrics, { shouldDirty: true }),
    remove: async () => {
      if (await actions.clear()) onDone();
    },
  };
}
