'use client';

import React from 'react';
import { useTranslations } from 'next-intl';

import KeyFigure, { KeyStrip } from '@/components/KeyFigure/KeyFigure';
import {
  formatCompactUsd,
  formatDrawdown,
  formatFraction,
  formatSharePriceValue,
  formatSignedFraction,
} from '@/lib/utils/format';
import DotBar from '@/ui/DotBar/DotBar';

import styles from './Factsheet.module.scss';
import type { FactsheetModel } from './useFactsheet';

/** The factsheet's five key numbers: TVL, the share price, the result since launch, the drawdown and the depositors. */
const FactsheetKeys: React.FC<{ vm: FactsheetModel }> = ({ vm }) => {
  const t = useTranslations('Factsheet');
  return (
    <KeyStrip
      columns={5}
      className={styles.vkeys}
    >
      <KeyFigure
        label={t('k.tvl')}
        value={formatCompactUsd(vm.tvl)}
        sub={t('k.tvlSub')}
      />
      <KeyFigure
        label={t('k.price')}
        value={vm.sharePrice.value === null ? '—' : formatSharePriceValue(vm.sharePrice.value)}
        sub={
          vm.sharePrice.dayChange === null
            ? t('k.priceSub')
            : t('k.priceDay', { change: formatSignedFraction(vm.sharePrice.dayChange, 2) })
        }
      />
      <KeyFigure
        label={t('k.all')}
        value={formatSignedFraction(vm.sinceLaunch, 1)}
        sub={vm.stat?.ageDays != null ? t('k.record', { days: vm.stat.ageDays }) : ' '}
        tone={vm.sinceLaunch === null ? undefined : vm.sinceLaunch >= 0 ? styles.up : styles.dn}
      />
      <KeyFigure
        label={t('k.drawdown')}
        value={formatDrawdown(vm.drawdown)}
        sub={t('k.drawdownSub')}
        tone={vm.drawdown ? styles.dn : undefined}
      />
      <KeyFigure
        label={t('k.depositors')}
        value={vm.stat?.depositors ?? '—'}
        sub={vm.inProfit !== null ? t('k.inProfit', { pct: formatFraction(vm.inProfit, 0) }) : undefined}
      >
        {vm.inProfit !== null ? (
          <DotBar
            value={vm.inProfit}
            max={1}
            rows={2}
            tone="up"
            label={t('k.inProfitLabel')}
            text={t('k.inProfit', { pct: formatFraction(vm.inProfit, 0) })}
          />
        ) : null}
      </KeyFigure>
    </KeyStrip>
  );
};

export default FactsheetKeys;
