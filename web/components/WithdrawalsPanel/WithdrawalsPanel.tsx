'use client';

import React from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';
import type { Address } from 'viem';

import GasNotice from '@/components/Ticket/GasNotice';
import type { VaultDetails } from '@/lib/hooks/useVault';
import { useNow } from '@/lib/hooks/useNow';
import { useOpenMarkets } from '@/lib/hooks/useOpenMarkets';
import { useStopArgs } from '@/lib/hooks/useStopArgs';
import { useVaultActions } from '@/lib/hooks/useVaultActions';
import { useWithdrawals } from '@/lib/hooks/useWithdrawals';
import { sameAddress } from '@/lib/utils/address';
import { formatDuration, formatUsd, shortAddress } from '@/lib/utils/format';
import { WITHDRAWAL_GRACE_S } from '@/lib/vaults/math';
import Button from '@/ui/Button/Button';
import Card from '@/ui/Card/Card';
import Confirm from '@/ui/Confirm/Confirm';

import styles from './WithdrawalsPanel.module.scss';

type Props = { vault: Address; details: VaultDetails; user?: Address };

/** Withdrawals waiting for USDC from HyperCore. Anyone can push them forward. */
const WithdrawalsPanel: React.FC<Props> = ({ vault, details, user }) => {
  const t = useTranslations('Withdrawals');
  const actions = useVaultActions(vault);
  const stop = useStopArgs(vault);
  const markets = useOpenMarkets(vault);
  const now = useNow(10_000);
  const rows = useWithdrawals(vault, details.state.nextWithdrawalId);
  const unpaid = rows.filter((row) => !row.paid);
  const mine = rows.filter((row) => sameAddress(row.owner, user)).slice(0, 5);
  const shown = [...unpaid, ...mine.filter((row) => row.paid)];

  return (
    <Card title={t('title')}>
      <p className={styles.explain}>{t('explain')}</p>
      {unpaid.length ? <GasNotice vault={vault} /> : null}
      {shown.length === 0 ? (
        <p className={styles.muted}>{t('none')}</p>
      ) : (
        <ul className={styles.list}>
          {shown.map((row) => {
            const age = now - row.requestedAt;
            const overdue = !row.paid && age >= WITHDRAWAL_GRACE_S;
            const isMine = sameAddress(row.owner, user);
            return (
              <li
                key={row.id.toString()}
                className={clsx(styles.row, overdue && styles.overdue)}
              >
                <span className={styles.amount}>{formatUsd(row.assets)}</span>
                <span className={styles.meta}>
                  <span>{isMine ? t('you') : shortAddress(row.owner)}</span>
                  <span>{formatDuration(age)}</span>
                </span>
                {row.paid ? (
                  <span className={styles.paid}>{t('paid')}</span>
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
                    onClick={() => actions.processWithdrawal(row.id, markets)}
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
