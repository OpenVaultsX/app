'use client';

import React, { useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';

import PerformanceChart, { type PerformanceMetric } from '@/components/PerformanceChart/PerformanceChart';
import { windowed, type HistoryPoint } from '@/lib/performance/metrics';
import Tabs from '@/ui/Tabs/Tabs';
import { NUMBER_LOCALE } from '@/lib/utils/format';

import styles from './VaultPerformance.module.scss';

const RANGES = { '7d': 7 * 86_400, '30d': 30 * 86_400, all: null } as const;
type Range = keyof typeof RANGES;

type Props = {
  points: HistoryPoint[];
  isLoading: boolean;
  empty?: boolean;
  /** The connected holder's earnings over the same samples; the 'Yours' tab shows when present. */
  mine?: HistoryPoint[];
};

/** The vault's line over the chosen window, as return or as USDC earned (the hero above carries the numbers). */
const VaultPerformance: React.FC<Props> = ({ points, isLoading, empty = false, mine = [] }) => {
  const t = useTranslations('Performance');
  const [metric, setMetric] = useState<PerformanceMetric>('return');
  const [range, setRange] = useState<Range>('30d');
  const source = metric === 'mine' && mine.length ? mine : points;
  const visible = useMemo(() => windowed(source, RANGES[range]), [source, range]);
  const myNow = mine.at(-1)?.earned;

  const enough = visible.length >= 2;

  return (
    <section className={styles.performance}>
      <div className={styles.top}>
        {metric === 'mine' && myNow !== undefined ? (
          <span className={styles.mineNow}>
            {t('mineNow')}{' '}
            <strong className={myNow >= 0 ? styles.up : styles.down}>
              {myNow >= 0 ? '+' : '−'}${Math.abs(myNow).toLocaleString(NUMBER_LOCALE, { maximumFractionDigits: 2 })}
            </strong>
          </span>
        ) : null}
        <div className={styles.controls}>
          <Tabs
            label={t('metric')}
            value={metric}
            onChange={setMetric}
            options={[
              { value: 'return', label: t('metricReturn') },
              { value: 'earned', label: t('metricEarned') },
              ...(mine.length ? [{ value: 'mine' as const, label: t('metricMine') }] : []),
            ]}
          />
          <Tabs
            label={t('window')}
            value={range}
            onChange={setRange}
            options={(Object.keys(RANGES) as Range[]).map((value) => ({ value, label: t(`rangeShort.${value}`) }))}
          />
        </div>
      </div>
      <div className={styles.chartArea}>
        {empty ? (
          <p className={styles.empty}>{t('emptyVault')}</p>
        ) : enough ? (
          <PerformanceChart
            points={visible}
            metric={metric}
          />
        ) : (
          <p className={styles.empty}>{isLoading ? t('loading') : t('empty')}</p>
        )}
      </div>
    </section>
  );
};

export default VaultPerformance;
