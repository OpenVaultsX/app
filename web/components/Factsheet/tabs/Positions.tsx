'use client';

import React from 'react';

import { useTranslations } from 'next-intl';

import PositionsTable from '@/components/Positions/PositionsTable';

import { formatCompactUsd } from '@/lib/utils/format';

import EmptyState from '@/ui/EmptyState/EmptyState';
import InfoTip from '@/ui/InfoTip/InfoTip';

import styles from '../Factsheet.module.scss';
import HoldingsTables from '../HoldingsTables';
import type { Props } from './props';
import { usePositionsTab } from './usePositionsTab';

const Positions: React.FC<Props> = ({ vault, details, stat }) => {
  const t = useTranslations('Factsheet');
  const { loading, positions, spot, orders, nav, total, cap } = usePositionsTab(vault, details, stat);
  if (loading) return <p className={styles.note}>{t('pos.loading')}</p>;
  const holdings = (
    <HoldingsTables
      spot={spot}
      orders={orders}
    />
  );
  if (!positions.length)
    return (
      <>
        <EmptyState title={t('pos.none')}>
          <p>{details.state.emergency ? t('pos.noneStopped') : t('pos.noneFlat')}</p>
        </EmptyState>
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
