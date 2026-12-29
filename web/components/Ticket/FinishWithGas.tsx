'use client';

import React from 'react';
import { useTranslations } from 'next-intl';

import { NUMBER_LOCALE } from '@/lib/utils/format';
import { GAS_TOPUP_HYPE } from '@/lib/vaults/leader';
import { walletCoversTopUp } from '@/lib/vaults/unpaid';
import { GAS_TOPUP_WEI } from '@/lib/hooks/useWithdrawFlow';
import Button from '@/ui/Button/Button';
import Confirm from '@/ui/Confirm/Confirm';

import styles from './Ticket.module.scss';

const hypeFormat = new Intl.NumberFormat(NUMBER_LOCALE, { maximumFractionDigits: 4 });

type Props = {
  /** The connected wallet's HYPE on HyperEVM (wei), undefined until read. */
  walletHype: bigint | undefined;
  pending: boolean;
  onFinish: () => void;
};

/**
 * The one action for a withdrawal waiting for the vault's HyperCore gas: "Add HYPE and finish", two wallet prompts
 * (fundCoreGas, then processWithdrawal once it is confirmed), said before the first. A wallet with no HYPE to pay is
 * told so instead of sent to a failing transaction.
 */
const FinishWithGas: React.FC<Props> = ({ walletHype, pending, onFinish }) => {
  const t = useTranslations('Ticket');
  const amount = hypeFormat.format(GAS_TOPUP_HYPE);
  const covers = walletCoversTopUp(walletHype, GAS_TOPUP_WEI);
  return (
    <div className={styles.payGas}>
      <p>{t('pay.gasWhy')}</p>
      {covers === false ? (
        <p className={styles.err}>{t('pay.noHype', { amount })}</p>
      ) : (
        <Confirm
          title={t('pay.confirm.title')}
          points={(t.raw('pay.confirm.points') as string[]).map((point) => point.replace('{amount}', amount))}
          confirmLabel={t('pay.confirm.ok')}
          cancelLabel={t('pay.confirm.cancel')}
          onConfirm={onFinish}
          trigger={(open) => (
            <Button
              size="small"
              loading={pending}
              disabled={covers === null}
              onClick={open}
            >
              {t('pay.finish', { amount })}
            </Button>
          )}
        />
      )}
    </div>
  );
};

export default FinishWithGas;
