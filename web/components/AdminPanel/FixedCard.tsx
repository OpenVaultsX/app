'use client';

import React from 'react';
import { useTranslations } from 'next-intl';

import { factoryConstants as F, vaultConstants as V } from '@/lib/contracts/generated/constants';
import { formatBps, formatDuration, formatUsd } from '@/lib/utils/format';
import Card from '@/ui/Card/Card';

import styles from './AdminPanel.module.scss';

/** Values compiled into the contracts that no one can change, listed for review. */
const FixedCard: React.FC = () => {
  const t = useTranslations('Admin');
  return (
    <Card title={t('fixedTitle')}>
      <p className={styles.note}>{t('fixedNote')}</p>
      <dl className={styles.fixed}>
        {[
          // From the contract sources (lib/contracts/generated/constants.ts), as deployed.
          [t('minWithdrawal'), formatUsd(V.MIN_WITHDRAWAL)],
          [t('withdrawalGrace'), formatDuration(Number(V.WITHDRAWAL_GRACE))],
          [t('drawdownWindow'), formatDuration(Number(V.DRAWDOWN_WINDOW))],
          [t('emergencyBand'), formatBps(Number(V.EMERGENCY_PRICE_BAND_BPS))],
          [t('maxLockup'), formatDuration(Number(F.MAX_LOCKUP))],
          [t('maxMarkets'), V.MAX_MARKETS.toString()],
          [t('maxDexes'), V.MAX_PERP_DEXES.toString()],
          [t('maxSpots'), V.MAX_TRACKED_SPOTS.toString()],
          [t('maxCoreVaults'), V.MAX_CORE_VAULTS.toString()],
        ].map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </Card>
  );
};

export default FixedCard;
