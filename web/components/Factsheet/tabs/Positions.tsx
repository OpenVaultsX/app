'use client';

import React from 'react';

import { useTranslations } from 'next-intl';

import { useCoreAccount } from '@/lib/hooks/useCoreAccount';

import { formatCompactUsd, usdcToNumber } from '@/lib/utils/format';
import { exposureCap } from '@/lib/vaults/discover';

import InfoTip from '@/ui/InfoTip/InfoTip';

import styles from '../Factsheet.module.scss';
import HoldingsTables from '../HoldingsTables';
import PositionsTable from '../PositionsTable';
import type { Props } from './props';

const Positions: React.FC<Props> = ({ vault, details, stat }) => {
  const t = useTranslations('Factsheet');
  const core = useCoreAccount(vault);
  const positions = core.data?.positions ?? [];
  const nav = usdcToNumber(details.netAssets ?? 0n);
  const total = positions.reduce((sum, p) => sum + Math.abs(p.positionValue), 0);
  const cap = stat ? exposureCap(stat) : null;
  if (core.isLoading) return <p className={styles.note}>{t('pos.loading')}</p>;
  const holdings = (
    <HoldingsTables
      spot={core.data?.spot ?? []}
      orders={core.data?.openOrders ?? []}
    />
  );
  if (!positions.length)
    return (
      <>
        <div className={styles.empty}>
          <h3>{t('pos.none')}</h3>
          <p>{details.state.emergency ? t('pos.noneStopped') : t('pos.noneFlat')}</p>
        </div>
        {holdings}
      </>
    );
  return (
    <>
      <PositionsTable positions={positions} />
      <p className={styles.sumline}>
        {t('pos.sum', { notional: formatCompactUsd(total), nav: formatCompactUsd(nav) })}{' '}
        {cap !== null ? (
          <InfoTip label={t('pos.capAbout')}>
            {cap === 'offchain' ? t('pos.capApi') : cap === 'none' ? t('pos.capNone') : t('pos.cap', { x: cap })}
          </InfoTip>
        ) : null}
      </p>
      {holdings}
    </>
  );
};

export default Positions;
