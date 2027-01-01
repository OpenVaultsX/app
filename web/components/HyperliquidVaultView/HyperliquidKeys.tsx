'use client';

import React from 'react';
import { useTranslations } from 'next-intl';

import fs from '@/components/Factsheet/Factsheet.module.scss';
import KeyFigure, { KeyStrip } from '@/components/KeyFigure/KeyFigure';
import { useGapHint } from '@/components/VaultBits/useVaultBits';
import { formatBps, formatCompactUsd, formatDrawdown, formatFraction, formatSignedFraction } from '@/lib/utils/format';
import { formatAxisDate, LONG_SPAN } from '@/lib/utils/chartAxis';
import { depositorsText } from '@/lib/vaults/discover';

import type { HyperliquidVaultModel } from './useHyperliquidVaultView';
import styles from './HyperliquidVaultView.module.scss';

/** The vault's key figures: the same VaultStats Discover shows, with the reason where Hyperliquid gives none. */
const HyperliquidKeys: React.FC<{ vm: HyperliquidVaultModel }> = ({ vm }) => {
  const t = useTranslations('HyperliquidVault');
  const tf = useTranslations('Factsheet');
  const hint = useGapHint();
  return (
    <KeyStrip
      columns={9}
      className={styles.keys}
    >
      <KeyFigure
        label={tf('k.tvl')}
        value={formatCompactUsd(vm.stat.tvl)}
        hint={t('hint.tvl')}
      />
      <KeyFigure
        label={t('k.month')}
        value={formatSignedFraction(vm.stat.month, 1)}
        sub={
          vm.data.figures.apr !== null
            ? t('sub.monthApr', { apr: formatFraction(vm.data.figures.apr, 1) })
            : t('sub.month')
        }
        hint={hint(vm.stat, 'month') ?? t('hint.month')}
        tone={vm.stat.month === null ? undefined : vm.stat.month >= 0 ? fs.up : fs.dn}
      />
      <KeyFigure
        label={tf('k.all')}
        value={formatSignedFraction(vm.stat.sinceLaunch, 1)}
        sub={t('sub.all')}
        hint={hint(vm.stat, 'sinceLaunch') ?? t('hint.all')}
        tone={vm.stat.sinceLaunch === null ? undefined : vm.stat.sinceLaunch >= 0 ? fs.up : fs.dn}
      />
      <KeyFigure
        label={tf('k.drawdown')}
        value={formatDrawdown(vm.stat.maxDrawdown)}
        sub={t('sub.drawdown')}
        hint={hint(vm.stat, 'maxDrawdown') ?? t('hint.drawdown')}
        tone={vm.stat.maxDrawdown ? fs.dn : undefined}
      />
      <KeyFigure
        label={tf('k.depositors')}
        value={depositorsText(vm.stat)}
        sub={
          vm.stat.inProfit !== null && vm.stat.inProfit !== undefined
            ? tf('k.inProfit', { pct: formatFraction(vm.stat.inProfit, 0) })
            : vm.capped
              ? t('sub.capped')
              : undefined
        }
        hint={vm.capped ? t('followersCapped') : (hint(vm.stat, 'depositors') ?? t('hint.depositors'))}
      />
      <KeyFigure
        label={t('k.stake')}
        value={formatFraction(vm.stat.leaderStake, 1)}
        sub={vm.stat.leaderStakeUsd !== null ? formatCompactUsd(vm.stat.leaderStakeUsd) : undefined}
        hint={hint(vm.stat, 'leaderStake') ?? t('hint.stake')}
      />
      <KeyFigure
        label={t('fee')}
        value={vm.stat.feeBps === null ? '—' : formatBps(vm.stat.feeBps)}
        sub={t('sub.fee')}
        hint={hint(vm.stat, 'feeBps') ?? t('hint.fee')}
      />
      <KeyFigure
        label={t('lockup')}
        value={t('lockupValue', { days: vm.lockDays })}
        sub={t('sub.lockup')}
        hint={t('hint.lockup')}
      />
      <KeyFigure
        label={t('age')}
        value={vm.stat.ageDays === null ? '—' : t('ageValue', { days: vm.stat.ageDays })}
        sub={
          vm.stat.createdAt !== null
            ? t('sub.since', { date: formatAxisDate(vm.stat.createdAt, LONG_SPAN + 1) })
            : undefined
        }
        hint={hint(vm.stat, 'ageDays')}
      />
    </KeyStrip>
  );
};

export default HyperliquidKeys;
