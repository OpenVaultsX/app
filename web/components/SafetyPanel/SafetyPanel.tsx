'use client';

import React from 'react';
import { useTranslations } from 'next-intl';
import type { Address } from 'viem';
import { useReadContract } from 'wagmi';

import { chain } from '@/lib/config/network';
import { openVaultAbi } from '@/lib/contracts';

import type { VaultDetails } from '@/lib/hooks/useVault';
import { useStopArgs } from '@/lib/hooks/useStopArgs';
import { useVaultActions } from '@/lib/hooks/useVaultActions';
import { useNow } from '@/lib/hooks/useNow';
import { formatBps, formatDuration, formatPct, formatUsd } from '@/lib/utils/format';
import { drawdownStopOff, pastDrawdownLimit, PRICE_CONFIRM_S, SIGHTING_GAP_S } from '@/lib/vaults/math';
import Button from '@/ui/Button/Button';
import Confirm from '@/ui/Confirm/Confirm';
import Card from '@/ui/Card/Card';

import styles from './SafetyPanel.module.scss';

type Props = { vault: Address; details: VaultDetails; user?: Address };

/** Actions any depositor can take so that exits never depend on the leader alone. */
const SafetyPanel: React.FC<Props> = ({ vault, details, user }) => {
  const t = useTranslations('SafetyPanel');
  const actions = useVaultActions(vault);
  const stop = useStopArgs(vault);
  const { state } = details;
  const checkpoint = useReadContract({
    address: vault,
    abi: openVaultAbi,
    functionName: 'checkpointPrice',
    chainId: chain.id,
    query: { refetchInterval: 10_000 },
  });
  const seen = useReadContract({
    address: vault,
    abi: openVaultAbi,
    functionName: 'drawdownSeenAt',
    chainId: chain.id,
    query: { refetchInterval: 10_000 },
  });
  const lastSeen = useReadContract({
    address: vault,
    abi: openVaultAbi,
    functionName: 'drawdownLastSeenAt',
    chainId: chain.id,
    query: { refetchInterval: 10_000 },
  });
  const now = useNow(1_000);
  const peak = useReadContract({
    address: vault,
    abi: openVaultAbi,
    functionName: 'peakPrice',
    chainId: chain.id,
    query: { refetchInterval: 10_000 },
  });
  // The leader may stop the vault any time; anyone else only past the drawdown limit (triggerEmergency reverts with
  // EmergencyConditionNotMet otherwise). Overdue withdrawals are stopped from the withdrawals list.
  const isLeader = user?.toLowerCase() === state.leader.toLowerCase();
  const noDrawdownStop = drawdownStopOff(details.maxDrawdownBps);
  // When a recorded drawdown can stop the vault (0: none recorded, or the last sighting is too old: the contract
  // needs sightings at most PRICE_CONFIRM_S / 4 apart and starts again after a longer gap).
  const lastSighting = Number(lastSeen.data ?? 0n);
  const sightingLive = lastSighting > 0 && now <= lastSighting + SIGHTING_GAP_S;
  const stopAt = seen.data && sightingLive ? Number(seen.data) + PRICE_CONFIRM_S : 0;
  const reference = checkpoint.data ?? 0n;
  const price = details.sharePrice ?? 0n;
  const pastLimit =
    reference > 0n &&
    pastDrawdownLimit({
      price,
      checkpointPrice: reference,
      peakPrice: peak.data ?? 0n,
      maxDrawdownBps: details.maxDrawdownBps,
    });
  const change =
    reference > 0n && details.sharePrice !== null ? Number((price * 1_000_000n) / reference) / 1e4 - 100 : null;

  return (
    <Card title={t('title')}>
      {state.emergency ? (
        <p className={styles.danger}>{t('emergencyOn')}</p>
      ) : (
        <p className={styles.note}>
          {noDrawdownStop ? t('rulesNoDrawdown') : t('rules', { drawdown: formatBps(details.maxDrawdownBps) })}
        </p>
      )}

      {state.emergency && state.totalOwed > 0n ? (
        <div className={styles.row}>
          <span>{t('owed', { amount: formatUsd(state.totalOwed) })}</span>
          <Button
            size="small"
            loading={actions.pending}
            onClick={() => actions.withdrawFromCore(state.totalOwed)}
          >
            {t('bringBack')}
          </Button>
        </div>
      ) : null}

      {!state.emergency && !isLeader && !pastLimit && !noDrawdownStop ? (
        <p className={styles.note}>
          {change === null
            ? t('triggerWhen', { drawdown: formatBps(details.maxDrawdownBps) })
            : t('triggerWhenNow', { drawdown: formatBps(details.maxDrawdownBps), now: formatPct(change) })}
        </p>
      ) : null}
      {!state.emergency && !isLeader && pastLimit && stopAt === 0 ? (
        // A drawdown stops the vault only if it is still there PRICE_CONFIRM_DELAY later: the first call records it.
        <Confirm
          title={t('recordTitle')}
          points={t.raw('recordPoints') as string[]}
          confirmLabel={t('record')}
          cancelLabel={t('confirmCancel')}
          onConfirm={() => actions.triggerEmergency(0n, stop)}
          trigger={(open) => (
            <Button
              theme="secondary"
              size="small"
              loading={actions.pending}
              onClick={open}
            >
              {t('record')}
            </Button>
          )}
        />
      ) : null}
      {!state.emergency && !isLeader && pastLimit && stopAt > now ? (
        // Each sighting keeps the record alive: the next must come within SIGHTING_GAP_S of the last.
        <div className={styles.row}>
          <span>
            {t('recorded', {
              time: formatDuration(stopAt - now),
              gap: formatDuration(Math.max(0, lastSighting + SIGHTING_GAP_S - now)),
            })}
          </span>
          <Button
            theme="secondary"
            size="small"
            loading={actions.pending}
            onClick={() => actions.triggerEmergency(0n, stop)}
          >
            {t('recordAgain')}
          </Button>
        </div>
      ) : null}
      {!state.emergency && (isLeader || (pastLimit && stopAt !== 0 && stopAt <= now)) ? (
        <Confirm
          title={t('confirmTitle')}
          points={t.raw('confirmPoints') as string[]}
          confirmLabel={t('trigger')}
          cancelLabel={t('confirmCancel')}
          tone="danger"
          onConfirm={() => actions.triggerEmergency(0n, stop)}
          trigger={(open) => (
            <Button
              theme="danger"
              size="small"
              loading={actions.pending}
              onClick={open}
            >
              {t('trigger')}
            </Button>
          )}
        />
      ) : null}
      {actions.error ? <p className={styles.error}>{actions.error}</p> : null}
    </Card>
  );
};

export default SafetyPanel;
