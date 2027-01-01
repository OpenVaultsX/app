'use client';

import React from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';
import type { Address } from 'viem';

import FinishWithGas from '@/components/Ticket/FinishWithGas';
import GasNotice from '@/components/Ticket/GasNotice';
import type { VaultContract } from '@/lib/vaults/contract';
import { useNow } from '@/lib/hooks/useNow';
import { usePayState } from '@/lib/hooks/usePayState';
import { useCloseList } from '@/lib/hooks/useCloseList';
import { useStopArgs } from '@/lib/hooks/useStopArgs';
import { useVaultActions } from '@/lib/hooks/useVaultActions';
import { GAS_TOPUP_WEI } from '@/lib/hooks/useWithdrawFlow';
import { useWithdrawals } from '@/lib/hooks/useWithdrawals';
import { sameAddress } from '@/lib/utils/address';
import { formatDuration, formatUsd, shortAddress, formatShares } from '@/lib/utils/format';
import { WITHDRAWAL_GRACE_S } from '@/lib/vaults/math';
import { needThrough } from '@/lib/vaults/quotes';
import { addGasAndFinish } from '@/lib/vaults/unpaid';
import Button from '@/ui/Button/Button';
import Card from '@/ui/Card/Card';
import Confirm from '@/ui/Confirm/Confirm';

import styles from './WithdrawalsPanel.module.scss';

type Props = { vault: Address; details: VaultContract; user?: Address };

/**
 * Withdrawals waiting for USDC from HyperCore, each with what its payment waits for (lib/vaults/unpaid). Anyone can
 * push them forward; when the vault's HyperCore gas is out, the oldest unpaid gets the two-call finish instead.
 */
const WithdrawalsPanel: React.FC<Props> = ({ vault, details, user }) => {
  const t = useTranslations('Withdrawals');
  const actions = useVaultActions(vault);
  const stop = useStopArgs(vault);
  const closeList = useCloseList(vault);
  const now = useNow(10_000);
  const rows = useWithdrawals(vault, details.state.nextWithdrawalId);
  const unpaid = rows.filter((row) => !row.paid);
  const pay = usePayState(vault, unpaid.length > 0);
  // Payments go in request order: the oldest unpaid is the one a top-up finishes.
  const oldest = unpaid.at(-1);
  const mine = rows.filter((row) => sameAddress(row.owner, user)).slice(0, 5);
  const shown = [...unpaid, ...mine.filter((row) => row.paid)];
  const stateText = (state: ReturnType<typeof pay.stateOf> | 'stopped') =>
    state === 'stopped'
      ? t('state.stopped')
      : state === 'covered'
        ? t('state.covered')
        : state === 'gas'
          ? t('state.gas')
          : state === 'transit'
            ? t('state.transit')
            : null;

  return (
    <Card title={t('title')}>
      <p className={styles.explain}>{t('explain')}</p>
      {unpaid.length && !details.state.emergency ? <GasNotice vault={vault} /> : null}
      {shown.length === 0 ? (
        <p className={styles.muted}>{t('none')}</p>
      ) : (
        <ul className={styles.list}>
          {shown.map((row) => {
            const age = now - row.requestedAt;
            const overdue = !row.paid && age >= WITHDRAWAL_GRACE_S;
            const isMine = sameAddress(row.owner, user);
            const ahead = rows.filter((r) => r.id < row.id && !r.paid).length;
            const state = row.paid
              ? 'paid'
              : details.state.emergency
                ? 'stopped'
                : pay.stateOf(row, needThrough(rows, row.id, pay.pOut ?? 0n));
            const finish = state === 'gas' && row.id === oldest?.id;
            return (
              <li
                key={row.id.toString()}
                className={clsx(styles.row, overdue && styles.overdue, finish && styles.gasRow)}
              >
                <span className={styles.amount}>
                  {row.paid ? formatUsd(row.paidAssets) : t('queued', { shares: formatShares(row.unpaid) })}
                </span>
                <span className={styles.meta}>
                  <span>{isMine ? t('you') : shortAddress(row.owner)}</span>
                  {!row.paid && ahead > 0 ? <span>{t('ahead', { count: ahead })}</span> : null}
                  {!row.paid && row.paidAssets > 0n ? (
                    <span>{t('paidSoFar', { amount: formatUsd(row.paidAssets) })}</span>
                  ) : null}
                  <span>{formatDuration(age)}</span>
                  {state && state !== 'paid' ? (
                    <span className={clsx(styles.state, state === 'gas' && styles.gasText)}>{stateText(state)}</span>
                  ) : null}
                </span>
                {row.paid ? (
                  <span className={styles.paid}>{t('paid')}</span>
                ) : finish ? (
                  <FinishWithGas
                    walletHype={pay.walletHype}
                    pending={actions.pending}
                    onFinish={() =>
                      void addGasAndFinish(actions, { id: row.id, topUp: GAS_TOPUP_WEI, markets: closeList })
                    }
                  />
                ) : overdue && !details.state.emergency ? (
                  <Confirm
                    title={t('stopConfirm.title')}
                    points={t.raw('stopConfirm.points') as string[]}
                    confirmLabel={t('stopConfirm.ok')}
                    cancelLabel={t('stopConfirm.cancel')}
                    tone="danger"
                    onConfirm={() => actions.triggerEmergency(row.id, stop)}
                    trigger={(open) => (
                      <Button
                        size="small"
                        theme="danger"
                        loading={actions.pending}
                        onClick={open}
                      >
                        {t('stop')}
                      </Button>
                    )}
                  />
                ) : (
                  <Button
                    size="small"
                    loading={actions.pending}
                    onClick={() => actions.processWithdrawal(row.id, closeList)}
                  >
                    {t('process')}
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {actions.error ? <p className={styles.error}>{actions.error}</p> : null}
    </Card>
  );
};

export default WithdrawalsPanel;
