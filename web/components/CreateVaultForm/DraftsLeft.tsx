'use client';

import React, { useMemo } from 'react';
import { useTranslations } from 'next-intl';
import { useAccount, useReadContracts } from 'wagmi';

import { Link } from '@/i18n/routing';
import { chain } from '@/lib/config/network';
import { OpenVault } from '@/lib/contracts';
import { batchesLeft } from '@/lib/create/draftPlan';
import { loadDrafts } from '@/lib/create/draftStore';
import { useHydrated } from '@/lib/hooks/useHydrated';

import styles from './CreateVaultForm.module.scss';

/**
 * The wallet's public vaults still in draft, as this browser kept their lists (a creation left before its start, a
 * signature declined): each with the steps left, read from the chain, and a way back to it. A list that turns out
 * started is said no more.
 */
const DraftsLeft: React.FC = () => {
  const t = useTranslations('Draft');
  const hydrated = useHydrated();
  const { address } = useAccount();
  const drafts = useMemo(() => (hydrated && address ? loadDrafts(address) : []), [hydrated, address]);
  const reads = useReadContracts({
    contracts: drafts.flatMap(({ vault }) => [
      { address: vault, abi: OpenVault.draft, functionName: 'draft', chainId: chain.id } as const,
      { address: vault, abi: OpenVault.lists, functionName: 'lists', chainId: chain.id } as const,
    ]),
    query: { enabled: drafts.length > 0 },
  });
  const open = drafts.flatMap((draft, i) => {
    const isDraft = reads.data?.[2 * i]?.result;
    const lists = reads.data?.[2 * i + 1]?.result as readonly [readonly number[], ...unknown[]] | undefined;
    if (isDraft !== true || !lists) return [];
    return [{ ...draft, steps: batchesLeft(draft.batches, lists[0].map(Number)).length + 1 }];
  });
  if (!open.length) return null;
  return (
    <>
      {open.map(({ vault, name, steps }) => (
        <p
          key={vault}
          className={styles.phone}
        >
          {t('resume', { name, count: steps })} <Link href={`/vault/${vault}/created`}>{t('resumeLink')}</Link>
        </p>
      ))}
    </>
  );
};

export default DraftsLeft;
