'use client';

import React from 'react';
import { useTranslations } from 'next-intl';

import { Link } from '@/i18n/routing';
import { formatUsd, shortAddress } from '@/lib/utils/format';
import Card from '@/ui/Card/Card';

import OwnerBadge from './OwnerBadge';
import TreasuryWithdraw from './TreasuryWithdraw';
import type { Send } from './admin';

import styles from './AdminPanel.module.scss';
import { useTreasuryCard } from './useTreasuryCard';

/** FeeRouter treasury: its HYPE and USDC balances and the owner's withdrawals. */
const TreasuryCard: React.FC<{ isOwner: boolean; send: Send; pending: boolean }> = ({ isOwner, send, pending }) => {
  const t = useTranslations('Admin');
  const vm = useTreasuryCard(send);

  return (
    <Card
      title={t('treasuryTitle')}
      actions={<OwnerBadge isOwner={isOwner} />}
    >
      <p className={styles.note}>{t('treasuryNote', { address: vm.feeRouter ? shortAddress(vm.feeRouter) : '—' })}</p>
      <p className={styles.note}>
        <Link href="/constants">{t('constantsLink')}</Link>
      </p>
      <div className={styles.balances}>
        <span>
          {t('hypeBalance')}: <strong>{vm.hype !== null ? `${vm.hype} HYPE` : '—'}</strong>
        </span>
        <span>
          {t('usdcBalance')}: <strong>{formatUsd(vm.usdc)}</strong>
        </span>
      </div>
      <TreasuryWithdraw
        disabled={!isOwner}
        pending={pending}
        onHype={vm.withdrawHype}
        onUsdc={vm.withdrawUsdc}
      />
    </Card>
  );
};

export default TreasuryCard;
