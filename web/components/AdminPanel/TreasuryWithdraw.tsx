'use client';

import React, { useState } from 'react';
import { useTranslations } from 'next-intl';
import { isAddress, parseEther, parseUnits, type Address } from 'viem';

import { shortAddress, USDC_DECIMALS } from '@/lib/utils/format';

import Button from '@/ui/Button/Button';
import Confirm from '@/ui/Confirm/Confirm';
import Input from '@/ui/Input/Input';

import { isAmount } from './admin';
import styles from './AdminPanel.module.scss';

type Props = {
  disabled: boolean;
  pending: boolean;
  onHype: (to: Address, amount: bigint) => unknown;
  onUsdc: (to: Address, amount: bigint) => unknown;
};

/** Recipient and amount fields with confirmed HYPE and USDC withdrawals from the FeeRouter. */
const TreasuryWithdraw: React.FC<Props> = ({ disabled, pending, onHype, onUsdc }) => {
  const t = useTranslations('Admin');
  const [to, setTo] = useState('');
  const [amount, setAmount] = useState('');
  const ok = isAddress(to) && isAmount(amount);
  const shortTo = ok ? shortAddress(to) : '';
  return (
    <div className={styles.createGrid}>
      <Input
        id="t-to"
        label={t('to')}
        placeholder="0x…"
        value={to}
        onChange={(event) => setTo(event.target.value)}
      />
      <Input
        id="t-amount"
        label={t('amount')}
        value={amount}
        onChange={(event) => setAmount(event.target.value)}
      />
      <div className={styles.inline}>
        <Confirm
          title={t('confirm.withdraw.title', { amount: `${amount} HYPE`, to: shortTo })}
          points={t.raw('confirm.withdraw.points') as string[]}
          confirmLabel={t('withdrawHype')}
          cancelLabel={t('confirm.cancel')}
          onConfirm={() => onHype(to as Address, parseEther(amount))}
          trigger={(open) => (
            <Button
              size="small"
              disabled={disabled || !ok}
              loading={pending}
              onClick={open}
            >
              {t('withdrawHype')}
            </Button>
          )}
        />
        <Confirm
          title={t('confirm.withdraw.title', { amount: `${amount} USDC`, to: shortTo })}
          points={t.raw('confirm.withdraw.points') as string[]}
          confirmLabel={t('withdrawUsdc')}
          cancelLabel={t('confirm.cancel')}
          onConfirm={() => onUsdc(to as Address, parseUnits(amount, USDC_DECIMALS))}
          trigger={(open) => (
            <Button
              size="small"
              theme="secondary"
              disabled={disabled || !ok}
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
