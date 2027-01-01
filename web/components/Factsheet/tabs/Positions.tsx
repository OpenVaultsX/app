'use client';

import React from 'react';

import { useTranslations } from 'next-intl';

import PositionsTable from '@/components/Positions/PositionsTable';

import { useCoreAccount } from '@/lib/hooks/useCoreAccount';
import { formatCompactUsd, usdcToNumber } from '@/lib/utils/format';
import { exposureCap } from '@/lib/vaults/discover';

import EmptyState from '@/ui/EmptyState/EmptyState';
import InfoTip from '@/ui/InfoTip/InfoTip';

import styles from '../Factsheet.module.scss';
import HoldingsTables from '../HoldingsTables';
import type { Props } from './props';

const Positions: React.FC<Props> = ({ vault, details, stat }) => {
  const t = useTranslations('Factsheet');
  // The vault's HyperCore account, its exposure against the net assets and the cap.
  const core = useCoreAccount(vault);
  const positions = core.data?.positions ?? [];
  const spot = core.data?.spot ?? [];
  const orders = core.data?.openOrders ?? [];
  const nav = usdcToNumber(details.netAssets ?? 0n);
  const total = positions.reduce((sum, p) => sum + Math.abs(p.positionValue), 0);
  const cap = stat ? exposureCap(stat) : null;
  if (core.isLoading) return <p className={styles.note}>{t('pos.loading')}</p>;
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
