'use client';

import React from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';
import type { Address } from 'viem';

import { terminalHref, vaultHref } from '@/components/AppShell/appPaths';
import EmergencyPanel from '@/components/EmergencyPanel/EmergencyPanel';
import SuspicionNotice from '@/components/SuspicionNotice/SuspicionNotice';
import { useSyncReport } from '@/components/SyncStatus/SyncStatus';
import OutsideFunds from '@/components/OutsideFunds/OutsideFunds';
import InkDot from '@/components/VaultArt/InkDot';
import { ModeTag, RiskBadge } from '@/components/VaultBits/VaultBits';
import SetupLine from '@/components/VaultReadiness/SetupLine';
import { Link } from '@/i18n/routing';
import { useOutsideFunds } from '@/lib/hooks/useOutsideFunds';
import { useVault, type VaultDetails } from '@/lib/hooks/useVault';
import { useVaultHistory, type VaultHistory } from '@/lib/hooks/useVaultHistory';
import { useVaultReadiness } from '@/lib/hooks/useVaultReadiness';
import { useRoleSettled } from '@/lib/hooks/useRoleSettled';
import { useVaultStats } from '@/lib/hooks/useVaultStats';
import { useVaultSuspicion } from '@/lib/hooks/useVaultSuspicion';
import { useOurVaultSync } from '@/lib/hooks/useVaultSync';
import { TradingMode } from '@/lib/types/vault';
import { sameAddress } from '@/lib/utils/address';
import { kindOfMode } from '@/lib/vaults/kinds';
import type { VaultStats } from '@/lib/vaults/stats';
import { buttonClass } from '@/ui/Button/Button';

import ShareDialog from './ShareDialog';
import StudioOverview from './StudioOverview';
import StudioSettings from './StudioSettings';
import StudioTrading from './StudioTrading';
import type { StudioTab } from './tabs';
import styles from './Studio.module.scss';

/** What every section gets: the vault's reads, its history and its statistics. */
export type StudioProps = {
  vault: Address;
  details: VaultDetails;
  history: VaultHistory | undefined;
  stat: VaultStats | undefined;
};

/**
 * The leader's studio for one vault: Overview, Trading and Settings (the sidebar picks the section), with Share as a
 * dialog and Trade as the way to the terminal. Figures come from the chain reads and the vault's event log, as on
 * the public page; "—" where unknown. The notices that need the leader (outside funds, suspicion, a stop) and the
 * setup steps of a new vault sit above every section until they are done.
 */
const Studio: React.FC<{ vault: Address; tab: StudioTab }> = ({ vault, tab }) => {
  const t = useTranslations('Studio');
  const { details, user, isLoading, error, sync } = useVault(vault);
  const history = useVaultHistory(vault);
  const { byAddress, sync: listSync } = useVaultStats();
  const stat = byAddress(vault);
  // The shell's sync bar: the vault's reads and the list's (the statistics), its portfolio, and the HyperCore account
  // where a section shows it (Trading; Overview and Settings read the chain only).
  useSyncReport(
    useOurVaultSync(vault, sync, listSync, {
      account: tab === 'trading',
      kind: details ? kindOfMode(details.state.mode) : undefined,
    }),
  );
  const readiness = useVaultReadiness(vault, details ?? null);
  const roleSettled = useRoleSettled();
  const outside = useOutsideFunds(vault, details ?? null);
  const suspicion = useVaultSuspicion(vault, {
    hasKey: details?.state.mode === TradingMode.Agent,
    trackedVaults: outside.trackedVaults,
    outside: outside.items,
  });

  // The wallet's reconnect decides who is looking: nothing role-dependent (the gate, the studio) until it is known.
  if (isLoading || !roleSettled) return <p className={styles.note}>{t('loading')}</p>;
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
      {/* The setup list itself lives on the vault page; here one line says what is left (nothing once done). A
          placeholder of the line's size holds the place while the facts behind it are read. */}
      {details.state.emergency ? null : readiness.loading ? (
        <p
          className={styles.note}
          aria-hidden="true"
        >
          &nbsp;
        </p>
      ) : (
        <SetupLine
          vault={vault}
          steps={readiness.steps}
          className={styles.note}
        />
      )}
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
            <Link href={publicHref}>{t('publicPage')}</Link>
          </p>
        </div>
        <div className={styles.acts}>
          {!details.state.emergency ? (
            <Link
              href={terminalHref(vault)}
              className={buttonClass({ theme: 'secondary', size: 'small' })}
            >
              {t('terminal')}
            </Link>
          ) : null}
          <ShareDialog {...props} />
        </div>
      </div>
      {tab === 'overview' ? <StudioOverview {...props} /> : null}
      {tab === 'settings' ? <StudioSettings {...props} /> : null}
      {tab === 'trading' ? <StudioTrading {...props} /> : null}
    </div>
  );
};

export default Studio;
