'use client';

import React, { useEffect, useRef } from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';
import type { Address } from 'viem';

import ActivityPanel from '@/components/ActivityPanel/ActivityPanel';
import DepositorsPanel from '@/components/DepositorsPanel/DepositorsPanel';
import OutsideFunds from '@/components/OutsideFunds/OutsideFunds';
import SuspicionNotice from '@/components/SuspicionNotice/SuspicionNotice';
import VaultReadiness from '@/components/VaultReadiness/VaultReadiness';
import EmergencyPanel from '@/components/EmergencyPanel/EmergencyPanel';
import InvestPanel from '@/components/InvestPanel/InvestPanel';
import KeyTerms from '@/components/KeyTerms/KeyTerms';
import ApiKeyPanel from '@/components/LeaderPanel/ApiKeyPanel';
import LeaderPanel from '@/components/LeaderPanel/LeaderPanel';
import SafetyPanel from '@/components/SafetyPanel/SafetyPanel';
import VaultHeader from '@/components/VaultHeader/VaultHeader';
import VaultPerformance from '@/components/VaultPerformance/VaultPerformance';
import VaultBoard from '@/components/VaultBoard/VaultBoard';
import VaultRules from '@/components/VaultRules/VaultRules';
import WithdrawalsPanel from '@/components/WithdrawalsPanel/WithdrawalsPanel';
import { useVault } from '@/lib/hooks/useVault';
import { useAutoPayout } from '@/lib/hooks/useAutoPayout';
import { useOutsideFunds } from '@/lib/hooks/useOutsideFunds';
import { useVaultSuspicion } from '@/lib/hooks/useVaultSuspicion';
import { useVaultActions } from '@/lib/hooks/useVaultActions';
import { useVaultReadiness } from '@/lib/hooks/useVaultReadiness';
import { useVaultHistory } from '@/lib/hooks/useVaultHistory';
import { TradingMode } from '@/lib/types/vault';
import { isEmptyVault } from '@/lib/vaults/empty';
import { holderEarnings } from '@/lib/performance/mine';
import { formatUsd } from '@/lib/utils/format';
import Button from '@/ui/Button/Button';

import styles from './VaultView.module.scss';

const VaultView: React.FC<{ vault: Address }> = ({ vault }) => {
  const t = useTranslations('VaultView');
  const { details, position, user, isLoading, error } = useVault(vault);
  const history = useVaultHistory(vault);
  const actions = useVaultActions(vault);
  const settings = useRef<HTMLDialogElement>(null);
  const apiKey = useRef<HTMLDialogElement>(null);
  const readiness = useVaultReadiness(vault, details ?? null);
  const payout = useAutoPayout(vault, details, user);
  const outside = useOutsideFunds(vault, details ?? null);
  const suspicion = useVaultSuspicion(vault, {
    hasKey: details?.state.mode === TradingMode.Agent,
    trackedVaults: outside.trackedVaults,
    outside: outside.items,
  });

  // From a showcase's Deposit link (#deposit): the deposit form exists only once the vault has loaded, so the
  // browser's own jump to the anchor misses it; go there once it is on the page.
  const jumped = useRef(false);
  const loaded = Boolean(details);
  useEffect(() => {
    if (!loaded || jumped.current || window.location.hash !== '#deposit') return;
    jumped.current = true;
    document.getElementById('deposit')?.scrollIntoView({ block: 'start' });
    document.getElementById('invest-amount')?.focus({ preventScroll: true });
  }, [loaded]);

  if (isLoading) return <p className={styles.note}>{t('loading')}</p>;
  if (error || !details) return <p className={styles.note}>{t('notFound')}</p>;

  const isLeader = user?.toLowerCase() === details.state.leader.toLowerCase();
  return (
    <div className={styles.view}>
      <VaultHeader
        vault={vault}
        details={details}
        history={history.data}
        onSettings={() => settings.current?.showModal()}
        onApiKey={() => apiKey.current?.showModal()}
        suspicion={suspicion.level}
      />
      {isLeader && details.state.mode === TradingMode.Agent ? (
        <dialog
          ref={apiKey}
          className={clsx(styles.settings, styles.narrow)}
          aria-label={t('apiKey')}
          onClick={(event) => {
            if (event.target === apiKey.current) apiKey.current?.close();
          }}
        >
          <div className={styles.settingsPanel}>
            <button
              type="button"
              className={styles.settingsClose}
              aria-label={t('close')}
              onClick={() => apiKey.current?.close()}
            >
              ×
            </button>
            <ApiKeyPanel
              vault={vault}
              details={details}
            />
          </div>
        </dialog>
      ) : null}
      {isLeader ? (
        <dialog
          ref={settings}
          className={styles.settings}
          aria-label={t('manage')}
          onClick={(event) => {
            if (event.target === settings.current) settings.current?.close();
          }}
        >
          <div className={styles.settingsPanel}>
            <button
              type="button"
              className={styles.settingsClose}
              aria-label={t('close')}
              onClick={() => settings.current?.close()}
            >
              ×
            </button>
            <LeaderPanel
              vault={vault}
              details={details}
            />
          </div>
        </dialog>
      ) : null}
      {details.state.emergency ? <EmergencyPanel vault={vault} /> : null}
      <SuspicionNotice suspicion={suspicion} />
      <OutsideFunds
        vault={vault}
        items={outside.items}
        total={outside.total}
      />
      {isLeader && !readiness.ready && !readiness.loading && !details.state.emergency ? (
        <VaultReadiness
          vault={vault}
          details={details}
          steps={readiness.steps}
          isLeader={isLeader}
          compact
        />
      ) : null}
      <div className={styles.columns}>
        <div className={styles.main}>
          <VaultPerformance
            points={history.data?.points ?? []}
            empty={isEmptyVault(details.netAssets)}
            mine={user && history.data ? holderEarnings(history.data.points, history.data.holderEvents, user) : []}
            isLoading={history.isLoading}
          />
          <VaultBoard
            vault={vault}
            notice={
              details.state.idleAssets > 0n ? (
                <>
                  <div className={styles.idle}>
                    <span>{t('idleOnEvm', { amount: formatUsd(details.state.idleAssets) })}</span>
                    {isLeader ? (
                      <Button
                        theme="secondary"
                        size="small"
                        disabled={actions.pending || details.state.emergency}
                        loading={actions.pending}
                        onClick={() => actions.deployToCore()}
                      >
                        {t('idleMove')}
                      </Button>
                    ) : null}
                  </div>
                  {isLeader && actions.error ? <p className={styles.idleError}>{actions.error}</p> : null}
                </>
              ) : null
            }
            extra={[
              {
                value: 'withdrawals',
                label: t('withdrawals'),
                content: (
                  <WithdrawalsPanel
                    vault={vault}
                    details={details}
                    user={user}
                  />
                ),
              },
              {
                value: 'activity',
                label: t('activity'),
                content: (
                  <ActivityPanel
                    activity={history.data?.activity ?? []}
                    user={user}
                  />
                ),
              },
              {
                value: 'depositors',
                label: t('depositors'),
                count: history.data?.depositors.length,
                content: (
                  <DepositorsPanel
                    depositors={history.data?.depositors ?? []}
                    supply={details.state.totalSupply}
                    sharePrice={details.sharePrice}
                    leader={details.state.leader}
                    user={user}
                  />
                ),
              },
              {
                value: 'rules',
                label: t('rules'),
                content: (
                  <div className={styles.stack}>
                    <VaultRules details={details} />
                    <SafetyPanel
                      vault={vault}
                      details={details}
                      user={user}
                    />
                  </div>
                ),
              },
            ]}
          />
        </div>
        <aside
          id="deposit"
          className={styles.side}
        >
          <InvestPanel
            vault={vault}
            details={details}
            position={position}
            user={user}
            payout={payout}
            outsideUsd={outside.total}
            suspicious={suspicion.level === 'suspicious'}
          />
          <KeyTerms
            details={details}
            depositors={history.data?.depositors}
          />
        </aside>
      </div>
    </div>
  );
};

export default VaultView;
