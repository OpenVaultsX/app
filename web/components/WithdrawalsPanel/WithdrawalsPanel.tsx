'use client';

import React from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';
import type { Address } from 'viem';

import FinishWithGas from '@/components/Ticket/FinishWithGas';
import GasNotice from '@/components/Ticket/GasNotice';
import type { VaultContract } from '@/lib/vaults/contract';
import { formatDuration, formatUsd, shortAddress, formatShares } from '@/lib/utils/format';
import Button from '@/ui/Button/Button';
import Card from '@/ui/Card/Card';
import Confirm from '@/ui/Confirm/Confirm';

import styles from './WithdrawalsPanel.module.scss';
import { useWithdrawalsPanel, type RowState } from './useWithdrawalsPanel';

type Props = { vault: Address; details: VaultContract; user?: Address };

/**
 * Withdrawals waiting for USDC from HyperCore, each with what its payment waits for (lib/vaults/unpaid). Anyone can
 * push them forward; when the vault's HyperCore gas is out, the oldest unpaid gets the two-call finish instead.
 */
const WithdrawalsPanel: React.FC<Props> = ({ vault, details, user }) => {
  const t = useTranslations('Withdrawals');
  const vm = useWithdrawalsPanel({ vault, details, user });
  const stateText = (state: RowState) =>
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
      {vm.hasUnpaid && !vm.stopped ? <GasNotice vault={vault} /> : null}
      {vm.items.length === 0 ? (
        <p className={styles.muted}>{t('none')}</p>
      ) : (
        <ul className={styles.list}>
          {vm.items.map(({ row, age, overdue, isMine, ahead, state, finish }) => {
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
                    walletHype={vm.walletHype}
                    pending={vm.pending}
                    onFinish={() => vm.finish(row.id)}
                  />
                ) : overdue && !vm.stopped ? (
                  <Confirm
                    title={t('stopConfirm.title')}
                    points={t.raw('stopConfirm.points') as string[]}
                    confirmLabel={t('stopConfirm.ok')}
                    cancelLabel={t('stopConfirm.cancel')}
                    tone="danger"
                    onConfirm={() => vm.stop(row.id)}
                    trigger={(open) => (
                      <Button
                        size="small"
                        theme="danger"
                        loading={vm.pending}
                        onClick={open}
                      >
                        {t('stop')}
                      </Button>
                    )}
                  />
                ) : (
                  <Button
                    size="small"
                    loading={vm.pending}
                    onClick={() => vm.process(row.id)}
                  >
                    {t('process')}
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {vm.error ? <p className={styles.error}>{vm.error}</p> : null}
    </Card>
  );
};

export default WithdrawalsPanel;
