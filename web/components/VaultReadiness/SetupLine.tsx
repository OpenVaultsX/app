'use client';

import React from 'react';
import { useTranslations } from 'next-intl';
import type { Address } from 'viem';

import { vaultHref } from '@/components/AppShell/appPaths';
import { Link } from '@/i18n/routing';
import type { SetupStep } from '@/lib/vaults/setupSteps';

type Props = { vault: Address; steps: readonly SetupStep[]; className?: string };

/**
 * One line about a vault's setup: how many steps are left, linking to the vault page, where the full list and its
 * buttons are (the only place that shows them). Nothing once setup is done.
 */
const SetupLine: React.FC<Props> = ({ vault, steps, className }) => {
  const ts = useTranslations('Setup');
  const left = steps.filter((step) => !step.done).length;
  if (!left) return null;
  return (
    <p className={className}>
      <Link href={`${vaultHref({ address: vault, mode: 'public' })}#setup`}>{ts('left', { count: left })}</Link>
    </p>
  );
};

export default SetupLine;
