'use client';

import React from 'react';
import { useTranslations } from 'next-intl';
import { formatEther } from 'viem';

import { formatBps } from '@/lib/utils/format';
import Card from '@/ui/Card/Card';

import AdminRow from './AdminRow';
import OwnerBadge from './OwnerBadge';
import PauseSwitch from './PauseSwitch';
import { parseHype, parseTargetPause, withBps, type Send } from './admin';

import styles from './AdminPanel.module.scss';
import { useAccountsCard } from './useAccountsCard';

/** VaultAccountFactory: deposit accounts' pause switch, entry fee, gas top-up and per-vault pause. */
const AccountsCard: React.FC<{ send: Send; pending: boolean }> = ({ send, pending }) => {
  const t = useTranslations('Admin');
  const { deployed, isAccountOwner, accountEntryFee, gasPerAccount, accountsPaused, accountCount, accountCall, ...vm } =
    useAccountsCard(send);

  return (
    <Card
      title={t('accountsTitle')}
      actions={<OwnerBadge isOwner={isAccountOwner} />}
    >
      {!deployed ? (
        <p className={styles.note}>{t('notDeployed')}</p>
      ) : (
        <>
          <p className={styles.note}>{t('accountsNote', { count: Number(accountCount) })}</p>
          <div className={styles.switches}>
            <PauseSwitch
              label={t('accountDeposits')}
              paused={accountsPaused}
              confirmTitle={t('confirm.pauseDeposits.title')}
              confirmPoints={t.raw('confirm.pauseDeposits.points') as string[]}
              canEdit={isAccountOwner}
              pending={pending}
              onChange={(paused) => accountCall('setDepositsPaused', [paused])}
            />
          </div>
          <AdminRow
            label={t('accountEntryFee')}
            hint={t('accountEntryFeeHint')}
            current={formatBps(accountEntryFee)}
            canEdit={isAccountOwner}
            pending={pending}
            edit={{
              placeholder: '0.01%',
              save: (i) => withBps(i, (bps) => accountCall('setPlatformEntryFee', [bps])),
            }}
          />
          <AdminRow
            label={t('gasPerAccount')}
            hint={t('gasPerAccountHint', {
              balance: vm.factoryHype ?? '—',
            })}
            current={`${formatEther(gasPerAccount)} HYPE`}
            canEdit={isAccountOwner}
            pending={pending}
            edit={{
              placeholder: '0.05',
              save: (i) => {
                const gas = parseHype(i);
                return gas === null ? null : accountCall('setGasPerAccount', [gas]);
              },
            }}
          />
          <AdminRow
            label={t('pauseVault')}
            hint={t('pauseVaultHint')}
            current="—"
            canEdit={isAccountOwner}
            pending={pending}
            edit={{
              placeholder: '0x…, on|off',
              save: (input) => {
                const target = parseTargetPause(input);
                return target ? accountCall('setTargetPaused', target) : null;
              },
            }}
          />
        </>
      )}
    </Card>
  );
};

export default AccountsCard;
