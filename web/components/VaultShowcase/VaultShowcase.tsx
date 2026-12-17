'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import type { Address } from 'viem';
import { useReadContract } from 'wagmi';

import BrandMark from '@/components/BrandMark/BrandMark';
import ConnectButton from '@/components/ConnectButton/ConnectButton';
import ShowcaseEditor from '@/components/ShowcaseEditor/ShowcaseEditor';
import SuspicionNotice from '@/components/SuspicionNotice/SuspicionNotice';
import ThemeSwitcher from '@/components/ThemeSwitcher/ThemeSwitcher';
import { Link } from '@/i18n/routing';
import { openVaultAbi } from '@/lib/contracts';
import { useOutsideFunds } from '@/lib/hooks/useOutsideFunds';
import { useVault } from '@/lib/hooks/useVault';
import { useVaultHistory } from '@/lib/hooks/useVaultHistory';
import { useVaultProfile } from '@/lib/hooks/useVaultProfile';
import { useVaultSuspicion } from '@/lib/hooks/useVaultSuspicion';
import { useTheme } from '@/lib/theme';
import { toFormValues } from '@/lib/types/profile';
import { TradingMode } from '@/lib/types/vault';
import { isEmptyVault } from '@/lib/vaults/empty';
import { MIN_USEFUL_DEPOSIT } from '@/lib/vaults/math';
import { depositCapFor } from '@/lib/vaults/quotes';
import { showcaseNumbers } from '@/lib/vaults/showcase';
import Button, { buttonClass } from '@/ui/Button/Button';

import ShowcaseView from './ShowcaseView';
import styles from './VaultShowcase.module.scss';

/** The editor is open while the address ends in #edit (the vault page's "Edit showcase" link). */
function useEditHash(): [boolean, (on: boolean) => void] {
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    const read = () => setEditing(window.location.hash === '#edit');
    read();
    window.addEventListener('hashchange', read);
    return () => window.removeEventListener('hashchange', read);
  }, []);
  const set = useCallback((on: boolean) => {
    const { pathname, search } = window.location;
    window.history.replaceState(window.history.state, '', `${pathname}${search}${on ? '#edit' : ''}`);
    setEditing(on);
  }, []);
  return [editing, set];
}

/**
 * The vault's showcase page (/vault/<address>/welcome): the leader's pitch from VaultProfiles beside the vault's own
 * figures, full screen. The leader edits it here, with the page itself as the preview.
 */
const VaultShowcase: React.FC<{ vault: Address }> = ({ vault }) => {
  const t = useTranslations('Showcase');
  const { icon } = useTheme();
  const { details, user, isLoading, error } = useVault(vault);
  const history = useVaultHistory(vault);
  const showcase = useVaultProfile(vault);
  const [editing, setEditing] = useEditHash();
  const leader = details?.state.leader;
  const leaderShares = useReadContract({
    address: vault,
    abi: openVaultAbi,
    functionName: 'balanceOf',
    args: leader ? [leader] : undefined,
    query: { enabled: Boolean(leader), refetchInterval: 15_000 },
  });
  const outside = useOutsideFunds(vault, details ?? null);
  const suspicion = useVaultSuspicion(vault, {
    hasKey: details?.state.mode === TradingMode.Agent,
    trackedVaults: outside.trackedVaults,
    outside: outside.items,
  });

  const bar = (
    <nav
      className={styles.bar}
      aria-label={t('bar')}
    >
      <Link
        href="/app"
        className={styles.logo}
      >
        <BrandMark
          id={icon}
          className={styles.mark}
        />
        <span>
          Open<i>vaults</i>
        </span>
      </Link>
      <span className={styles.barRight}>
        <ThemeSwitcher />
        <ConnectButton />
      </span>
    </nav>
  );

  if (isLoading || showcase.isLoading)
    return (
      <div className={styles.screen}>
        {bar}
        <p className={styles.note}>{t('loading')}</p>
      </div>
    );
  if (error || !details)
    return (
      <div className={styles.screen}>
        {bar}
        <p className={styles.note}>{t('notFound')}</p>
      </div>
    );

  const isLeader = user?.toLowerCase() === details.state.leader.toLowerCase();
  const empty = isEmptyVault(details.netAssets);
  const numbers = showcaseNumbers({
    points: history.data?.points,
    netAssets: details.netAssets,
    empty,
    depositors: history.data?.depositors.length,
    leaderShares: leaderShares.data,
    totalSupply: details.state.totalSupply,
    minLeaderShareBps: details.minLeaderShareBps,
  });
  const cap = leaderShares.data === undefined ? null : depositCapFor(details, leaderShares.data, false);
  const depositsClosed = cap !== null && cap < MIN_USEFUL_DEPOSIT;
  const profile = showcase.profile ?? null;

  let body: React.ReactNode;
  if (!showcase.available) {
    body = <p className={styles.note}>{t('notDeployed')}</p>;
  } else if (editing && isLeader) {
    body = (
      <ShowcaseEditor
        vault={vault}
        details={details}
        initial={toFormValues(profile)}
        exists={profile !== null}
        numbers={numbers}
        depositsClosed={depositsClosed}
        onDone={() => setEditing(false)}
      />
    );
  } else if (profile) {
    body = (
      <ShowcaseView
        vault={vault}
        details={details}
        profile={toFormValues(profile)}
        numbers={numbers}
        updatedAt={profile.updatedAt}
        depositsClosed={depositsClosed}
      />
    );
  } else {
    body = (
      <div className={styles.none}>
        <h1>{details.name}</h1>
        <p>{t('none')}</p>
        <Link
          href={`/vault/${vault}`}
          className={buttonClass({ theme: 'secondary' })}
        >
          {t('vaultPage')}
        </Link>
      </div>
    );
  }

  return (
    <div className={styles.screen}>
      {bar}
      {editing && !isLeader ? <p className={styles.leaderOnly}>{t('leaderOnly')}</p> : null}
      {isLeader && !editing && showcase.available ? (
        <div className={styles.leaderBar}>
          <span>{profile ? t('leaderHint') : t('leaderHintNone')}</span>
          <Button
            size="small"
            theme="secondary"
            onClick={() => setEditing(true)}
          >
            {profile ? t('edit') : t('create')}
          </Button>
        </div>
      ) : null}
      <SuspicionNotice suspicion={suspicion} />
      {body}
    </div>
  );
};

export default VaultShowcase;
