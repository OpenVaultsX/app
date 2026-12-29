'use client';

import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useTranslations } from 'next-intl';
import type { Address } from 'viem';

import { useVaultProfileActions } from '@/lib/hooks/useVaultProfile';
import { profileSchema, type ProfileFormValues } from '@/lib/types/profile';

/** The form behind a vault's showcase: checked as the contract checks it, saved in one transaction. */
export function useProfileForm(vault: Address, initial: ProfileFormValues) {
  const t = useTranslations('ShowcaseEditor');
  const actions = useVaultProfileActions(vault);
  const form = useForm<ProfileFormValues>({
    resolver: zodResolver(profileSchema),
    defaultValues: initial,
    mode: 'onTouched',
  });
  const { errors } = form.formState;

  /** What is wrong with a field, in words. */
  const problem = (key: keyof ProfileFormValues) => {
    const message = errors[key]?.message;
    return message ? (t.has(`error.${message}`) ? t(`error.${message}`) : t('error.invalid')) : undefined;
  };

  return { form, actions, problem };
}

export type ProfileForm = ReturnType<typeof useProfileForm>;
