'use client';

import React from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';
import type { Address } from 'viem';

import { terminalHref } from '@/components/AppShell/appPaths';
import EmergencyPanel from '@/components/EmergencyPanel/EmergencyPanel';
import OutsideFunds from '@/components/OutsideFunds/OutsideFunds';
import InkDot from '@/components/VaultArt/InkDot';
import { ModeTag, RiskBadge } from '@/components/VaultBits/VaultBits';
import SetupLine from '@/components/VaultReadiness/SetupLine';
import { Link } from '@/i18n/routing';
import type { VaultContract } from '@/lib/vaults/contract';
import type { VaultHistory } from '@/lib/hooks/useVaultHistory';
import { TradingMode } from '@/lib/types/vault';
import type { VaultStats } from '@/lib/vaults/stats';
import { buttonClass } from '@/ui/Button/Button';

import ShareDialog from './ShareDialog';
import StudioOverview from './StudioOverview';
import StudioSettings from './StudioSettings';
import StudioTrading from './StudioTrading';
import type { StudioTab } from './tabs';
import { useStudio } from './useStudio';
import styles from './Studio.module.scss';

/** What every section gets: the vault's reads, its history and its statistics. */
export type StudioProps = {
  vault: Address;
  details: VaultContract;
  history: VaultHistory | undefined;
  stat: VaultStats | undefined;
};

/**
 * The leader's studio for one vault: Overview, Trading and Settings (the sidebar picks the section), with Share as a
 * dialog and Trade as the way to the terminal. Figures come from the chain reads and the vault's event log, as on
 * the public page; "—" where unknown. The notices that need the leader (outside funds, a stop) and the
 * setup steps of a new vault sit above every section until they are done.
 */
const Studio: React.FC<{ vault: Address; tab: StudioTab }> = ({ vault, tab }) => {
  const t = useTranslations('Studio');
  const vm = useStudio(vault, tab);

  if (vm.state === 'loading') return <p className={styles.note}>{t('loading')}</p>;
  if (vm.state === 'missing') return <p className={styles.note}>{t('notFound')}</p>;
  if (vm.state === 'notLeader')
    return (
      <div className={styles.gate}>
        <h3>{t('notLeader.title')}</h3>
        <p>{vm.connected ? t('notLeader.body') : t('notLeader.connect')}</p>
        <Link
          href={vm.publicHref}
          className={buttonClass({ theme: 'secondary', size: 'small' })}
        >
          {t('publicPage')}
        </Link>
      </div>
    );
  const { details, stat, readiness, props } = vm;

  return (
    <div className={styles.page}>
      {details.state.emergency ? <EmergencyPanel vault={vault} /> : null}
      {/* An API vault is on the leader's conscience: no "outside the share price" warning (owner, 2026-12-27). */}
      {details.state.mode === TradingMode.Strict ? (
        <OutsideFunds
          vault={vault}
          items={vm.outside.items}
          total={vm.outside.total}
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
            <ModeTag vault={{ mode: vm.strict ? 'public' : 'api' }} />
            {stat ? <RiskBadge vault={stat} /> : null}
            <Link href={vm.publicHref}>{t('publicPage')}</Link>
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
