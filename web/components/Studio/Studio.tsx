'use client';

import React from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';
import type { Address } from 'viem';

import { terminalHref, vaultHref } from '@/components/AppShell/appPaths';
import EmergencyPanel from '@/components/EmergencyPanel/EmergencyPanel';
import SuspicionNotice from '@/components/SuspicionNotice/SuspicionNotice';
import OutsideFunds from '@/components/OutsideFunds/OutsideFunds';
import InkDot from '@/components/VaultArt/InkDot';
import { leaderName, ModeTag, RiskBadge } from '@/components/VaultBits/VaultBits';
import VaultReadiness from '@/components/VaultReadiness/VaultReadiness';
import { Link } from '@/i18n/routing';
import { useOutsideFunds } from '@/lib/hooks/useOutsideFunds';
import { useVault, type VaultDetails } from '@/lib/hooks/useVault';
import { useVaultHistory, type VaultHistory } from '@/lib/hooks/useVaultHistory';
import { useVaultReadiness } from '@/lib/hooks/useVaultReadiness';
import { useVaultStats } from '@/lib/hooks/useVaultStats';
import { useVaultSuspicion } from '@/lib/hooks/useVaultSuspicion';
import { TradingMode } from '@/lib/types/vault';
import { sameAddress } from '@/lib/utils/address';
import type { VaultStats } from '@/lib/vaults/stats';
import { buttonClass } from '@/ui/Button/Button';

import StudioDepositors from './StudioDepositors';
import StudioOverview from './StudioOverview';
import StudioSettings from './StudioSettings';
import StudioShare from './StudioShare';
import StudioTrading from './StudioTrading';
import { studioHref, type StudioTab } from './tabs';
import styles from './Studio.module.scss';

/** What every section gets: the vault's reads, its history and its statistics. */
export type StudioProps = {
  vault: Address;
  details: VaultDetails;
  history: VaultHistory | undefined;
  stat: VaultStats | undefined;
};

/**
 * The leader's studio for one vault: Overview, Share & grow, Depositors, Settings and Trading (the sidebar picks the
 * section). Figures come from the chain reads and the vault's event log, as on the public page; "—" where unknown.
 * The notices that need the leader (outside funds, suspicion, a stop, readiness) sit above every section.
 */
const Studio: React.FC<{ vault: Address; tab: StudioTab }> = ({ vault, tab }) => {
  const t = useTranslations('Studio');
  const { details, user, isLoading, error } = useVault(vault);
  const history = useVaultHistory(vault);
  const { byAddress } = useVaultStats();
  const stat = byAddress(vault);
  const readiness = useVaultReadiness(vault, details ?? null);
  const outside = useOutsideFunds(vault, details ?? null);
  const suspicion = useVaultSuspicion(vault, {
    hasKey: details?.state.mode === TradingMode.Agent,
    trackedVaults: outside.trackedVaults,
    outside: outside.items,
  });

  if (isLoading) return <p className={styles.note}>{t('loading')}</p>;
  if (error || !details) return <p className={styles.note}>{t('notFound')}</p>;
  const isLeader = sameAddress(user, details.state.leader);
  const publicHref = vaultHref({ address: vault, mode: 'public' });
  if (!isLeader)
    return (
      <div className={styles.gate}>
        <h3>{t('notLeader.title')}</h3>
        <p>{user ? t('notLeader.body') : t('notLeader.connect')}</p>
        <Link
          href={publicHref}
          className={buttonClass({ theme: 'secondary', size: 'small' })}
        >
          {t('publicPage')}
        </Link>
      </div>
    );

  const strict = details.state.mode === TradingMode.Strict;
  const props: StudioProps = { vault, details, history: history.data, stat };

  return (
    <div className={styles.page}>
      {details.state.emergency ? <EmergencyPanel vault={vault} /> : null}
      <SuspicionNotice suspicion={suspicion} />
      {/* An API vault is on the leader's conscience: no "outside the share price" warning (owner, 2026-12-27). */}
      {details.state.mode === TradingMode.Strict ? (
        <OutsideFunds
          vault={vault}
          items={outside.items}
          total={outside.total}
        />
      ) : null}
      {!readiness.ready && !readiness.loading && !details.state.emergency ? (
        <VaultReadiness
          vault={vault}
          details={details}
          steps={readiness.steps}
          isLeader
          compact
        />
      ) : null}
      <div className={styles.ph}>
        <InkDot
          seed={vault}
          monthReturn={stat?.month ?? null}
        />
        <div>
          <h1>{details.name}</h1>
          <p>
            <span className={clsx(details.state.emergency && styles.dn)}>
              {details.state.emergency ? t('stopped') : t('live')}
            </span>
            <ModeTag vault={{ mode: strict ? 'public' : 'api' }} />
            {stat ? <RiskBadge vault={stat} /> : null}
            {stat ? <span>{t('by', { leader: leaderName(stat) })}</span> : null}
          </p>
        </div>
        <div className={styles.acts}>
          <Link
            href={publicHref}
            className={buttonClass({ theme: 'secondary', size: 'small' })}
          >
            {t('publicPage')}
          </Link>
          {!details.state.emergency ? (
            <Link
              href={terminalHref(vault)}
              className={buttonClass({ theme: 'secondary', size: 'small' })}
            >
              {t('terminal')}
            </Link>
          ) : null}
          {tab !== 'share' ? (
            <Link
              href={studioHref(vault, 'share')}
              className={buttonClass({ size: 'small' })}
            >
              {t('share')}
            </Link>
          ) : null}
        </div>
      </div>
      {tab === 'overview' ? <StudioOverview {...props} /> : null}
      {tab === 'share' ? <StudioShare {...props} /> : null}
      {tab === 'depositors' ? <StudioDepositors {...props} /> : null}
      {tab === 'settings' ? <StudioSettings {...props} /> : null}
      {tab === 'trading' ? <StudioTrading {...props} /> : null}
    </div>
  );
};

export default Studio;
