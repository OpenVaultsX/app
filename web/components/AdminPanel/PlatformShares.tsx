'use client';

import React from 'react';
import { useTranslations } from 'next-intl';
import type { Address } from 'viem';

import { formatShares, formatUsd } from '@/lib/utils/format';
import Button from '@/ui/Button/Button';
import Confirm from '@/ui/Confirm/Confirm';

import styles from './AdminPanel.module.scss';
import { usePlatformShares, useShareRow } from './usePlatformShares';

/** One vault's platform shares with a redeem button (FeeRouter owner only). */
const Row: React.FC<{ vault: Address; name: string; shares: bigint; price: bigint | null; canRedeem: boolean }> = ({
  vault,
  name,
  shares,
  price,
  canRedeem,
}) => {
  const t = useTranslations('Admin');
  const vm = useShareRow(vault, name, shares, price);
  return (
    <div className={styles.shareRow}>
      <span>{name}</span>
      <span className={styles.mono}>{formatShares(shares)}</span>
      <span className={styles.mono}>{vm.value !== null ? formatUsd(vm.value) : '—'}</span>
      {canRedeem && vm.hasRouter ? (
        <Confirm
          title={t('redeemTitle', { name })}
          points={t.raw('redeemPoints') as string[]}
          confirmLabel={t('redeem')}
          cancelLabel={t('cancel')}
          onConfirm={vm.redeem}
          trigger={(open) => (
            <Button
              size="small"
              theme="secondary"
              loading={vm.pending}
              onClick={open}
            >
              {t('redeem')}
            </Button>
          )}
        />
      ) : (
        <span />
      )}
      {vm.error ? <span className={styles.rowError}>{vm.error}</span> : null}
    </div>
  );
};

/** The platform's performance-fee shares in every vault, their value, and redeeming them. */
const PlatformShares: React.FC<{ isOwner: boolean }> = ({ isOwner }) => {
  const t = useTranslations('Admin');
  const { rows, total } = usePlatformShares();

  return (
    <div className={styles.shares}>
      <p className={styles.note}>{t('sharesNote')}</p>
      {rows.length === 0 ? (
        <p className={styles.note}>{t('sharesNone')}</p>
      ) : (
        <>
          {rows.map((row) => (
            <Row
              key={row.vault.address}
              vault={row.vault.address}
              name={row.vault.name}
              shares={row.shares}
              price={row.vault.sharePrice}
              canRedeem={isOwner}
            />
          ))}
          <div className={styles.shareTotal}>
            {t('sharesTotal')} <strong>{formatUsd(total)}</strong>
          </div>
        </>
      )}
    </div>
  );
};

export default PlatformShares;
