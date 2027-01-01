'use client';

import React from 'react';
import { useTranslations } from 'next-intl';
import { formatEther, type Abi, type Address } from 'viem';
import { useAccount, useBalance, useReadContracts } from 'wagmi';

import { chain, deployment } from '@/lib/config/network';
import { vaultAccountFactoryAbi, VaultAccountFactory } from '@/lib/contracts';
import { sameAddress } from '@/lib/utils/address';
import { formatBps } from '@/lib/utils/format';
import Card from '@/ui/Card/Card';

import AdminRow from './AdminRow';
import OwnerBadge from './OwnerBadge';
import PauseSwitch from './PauseSwitch';
import { parseHype, parseTargetPause, withBps, type Send } from './admin';

import styles from './AdminPanel.module.scss';

/** VaultAccountFactory: deposit accounts' pause switch, entry fee, gas top-up and per-vault pause. */
const AccountsCard: React.FC<{ send: Send; pending: boolean }> = ({ send, pending }) => {
  const t = useTranslations('Admin');
  const { address: user } = useAccount();
  const accountFactory = deployment?.accountFactory;

  const a = { address: accountFactory } as const;
  const accountReads = useReadContracts({
    contracts: [
      { ...a, abi: VaultAccountFactory.owner, functionName: 'owner' },
      { ...a, abi: VaultAccountFactory.platformEntryFeeBps, functionName: 'platformEntryFeeBps' },
      { ...a, abi: VaultAccountFactory.gasPerAccount, functionName: 'gasPerAccount' },
      { ...a, abi: VaultAccountFactory.depositsPaused, functionName: 'depositsPaused' },
      { ...a, abi: VaultAccountFactory.accountCount, functionName: 'accountCount' },
    ],
    query: { enabled: Boolean(accountFactory) },
  });
  const accountOwner = accountReads.data?.[0]?.result as Address | undefined;
  const accountEntryFee = (accountReads.data?.[1]?.result as number | undefined) ?? 0;
  const gasPerAccount = (accountReads.data?.[2]?.result as bigint | undefined) ?? 0n;
  const accountsPaused = (accountReads.data?.[3]?.result as boolean | undefined) ?? false;
  const accountCount = (accountReads.data?.[4]?.result as bigint | undefined) ?? 0n;
  const accountFactoryHype = useBalance({ address: accountFactory, chainId: chain.id });
  const isAccountOwner = sameAddress(user, accountOwner);

  const accountCall = (functionName: string, args: unknown[]) =>
    send(accountFactory, vaultAccountFactoryAbi as Abi, functionName, args);

  return (
    <Card
      title={t('accountsTitle')}
      actions={<OwnerBadge isOwner={isAccountOwner} />}
    >
      {!accountFactory ? (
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
              balance: accountFactoryHype.data ? formatEther(accountFactoryHype.data.value) : '—',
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
