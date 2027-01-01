'use client';

import React from 'react';
import { useTranslations } from 'next-intl';
import type { Address } from 'viem';

import Button from '@/ui/Button/Button';
import Confirm from '@/ui/Confirm/Confirm';
import Input from '@/ui/Input/Input';

import styles from './AdminPanel.module.scss';
import { useTreasuryWithdraw } from './useTreasuryWithdraw';

type Props = {
  disabled: boolean;
  pending: boolean;
  onHype: (to: Address, amount: bigint) => unknown;
  onUsdc: (to: Address, amount: bigint) => unknown;
};

/** Recipient and amount fields with confirmed HYPE and USDC withdrawals from the FeeRouter. */
const TreasuryWithdraw: React.FC<Props> = ({ disabled, pending, onHype, onUsdc }) => {
  const t = useTranslations('Admin');
  const vm = useTreasuryWithdraw(onHype, onUsdc);
  return (
    <div className={styles.createGrid}>
      <Input
        id="t-to"
        label={t('to')}
        placeholder="0x…"
        value={vm.to}
        onChange={(event) => vm.setTo(event.target.value)}
      />
      <Input
        id="t-amount"
        label={t('amount')}
        value={vm.amount}
        onChange={(event) => vm.setAmount(event.target.value)}
      />
      <div className={styles.inline}>
        <Confirm
          title={t('confirm.withdraw.title', { amount: `${vm.amount} HYPE`, to: vm.shortTo })}
          points={t.raw('confirm.withdraw.points') as string[]}
          confirmLabel={t('withdrawHype')}
          cancelLabel={t('confirm.cancel')}
          onConfirm={vm.withdrawHype}
          trigger={(open) => (
            <Button
              size="small"
              disabled={disabled || !vm.ok}
              loading={pending}
              onClick={open}
            >
              {t('withdrawHype')}
            </Button>
          )}
        />
        <Confirm
          title={t('confirm.withdraw.title', { amount: `${vm.amount} USDC`, to: vm.shortTo })}
          points={t.raw('confirm.withdraw.points') as string[]}
          confirmLabel={t('withdrawUsdc')}
          cancelLabel={t('confirm.cancel')}
          onConfirm={vm.withdrawUsdc}
          trigger={(open) => (
            <Button
              size="small"
              theme="secondary"
              disabled={disabled || !vm.ok}
              loading={pending}
              onClick={open}
            >
              {t('withdrawUsdc')}
            </Button>
          )}
        />
      </div>
    </div>
  );
};

export default TreasuryWithdraw;
