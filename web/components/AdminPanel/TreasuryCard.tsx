'use client';

import React from 'react';
import { useTranslations } from 'next-intl';
import { formatEther, zeroAddress, type Abi } from 'viem';
import { useBalance, useReadContract } from 'wagmi';

import { Link } from '@/i18n/routing';
import { chain, deployment, usdcAddress } from '@/lib/config/network';
import { erc20Abi, feeRouterAbi } from '@/lib/contracts';
import { formatUsd, shortAddress } from '@/lib/utils/format';
import Card from '@/ui/Card/Card';

import OwnerBadge from './OwnerBadge';
import TreasuryWithdraw from './TreasuryWithdraw';
import type { Send } from './admin';

import styles from './AdminPanel.module.scss';

/** FeeRouter treasury: its HYPE and USDC balances and the owner's withdrawals. */
const TreasuryCard: React.FC<{ isOwner: boolean; send: Send; pending: boolean }> = ({ isOwner, send, pending }) => {
  const t = useTranslations('Admin');
  const feeRouter = deployment?.feeRouter;
  const routerHype = useBalance({ address: feeRouter, chainId: chain.id });
  const routerUsdc = useReadContract({
    address: usdcAddress,
    abi: erc20Abi,
    functionName: 'balanceOf',
    args: [feeRouter ?? zeroAddress],
  });

  return (
    <Card
      title={t('treasuryTitle')}
      actions={<OwnerBadge isOwner={isOwner} />}
    >
      <p className={styles.note}>{t('treasuryNote', { address: feeRouter ? shortAddress(feeRouter) : '—' })}</p>
      <p className={styles.note}>
        <Link href="/constants">{t('constantsLink')}</Link>
      </p>
      <div className={styles.balances}>
        <span>
          {t('hypeBalance')}: <strong>{routerHype.data ? `${formatEther(routerHype.data.value)} HYPE` : '—'}</strong>
        </span>
        <span>
          {t('usdcBalance')}: <strong>{formatUsd((routerUsdc.data as bigint | undefined) ?? 0n)}</strong>
        </span>
      </div>
      <TreasuryWithdraw
        disabled={!isOwner}
        pending={pending}
        onHype={(to, amount) => send(feeRouter, feeRouterAbi as Abi, 'withdrawHype', [to, amount])}
        onUsdc={(to, amount) => send(feeRouter, feeRouterAbi as Abi, 'withdraw', [usdcAddress, to, amount])}
      />
    </Card>
  );
};

export default TreasuryCard;
