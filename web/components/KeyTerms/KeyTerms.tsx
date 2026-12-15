'use client';

import React from 'react';
import { useTranslations } from 'next-intl';

import type { VaultDetails } from '@/lib/hooks/useVault';
import type { Depositor } from '@/lib/hooks/useVaultHistory';
import { deployment } from '@/lib/config/network';
import { formatBps, formatDuration, formatShares, formatUsd } from '@/lib/utils/format';
import { drawdownStopOff, sharesValue } from '@/lib/vaults/math';

import styles from './KeyTerms.module.scss';

type Props = { details: VaultDetails; depositors: Depositor[] | undefined };

/** What a depositor pays and how much the leader has in the vault, next to the deposit form. */
const KeyTerms: React.FC<Props> = ({ details, depositors }) => {
  const t = useTranslations('KeyTerms');
  const { state } = details;
  const leader = depositors?.find((d) => d.account.toLowerCase() === state.leader.toLowerCase());
  // The platform's cut of the performance fee, kept in the vault as shares on the FeeRouter until redeemed.
  const platform = depositors?.find((d) => d.account.toLowerCase() === deployment?.feeRouter?.toLowerCase());
  const stake =
    leader && state.totalSupply > 0n
      ? `${((Number(leader.shares) / Number(state.totalSupply)) * 100).toFixed(1)}%`
      : '—';

  const rows = [
    { label: t('performanceFee'), value: formatBps(details.performanceFeeBps), hint: t('performanceFeeHint') },
    { label: t('entryFee'), value: formatBps(details.entryFeeBps), hint: t('entryFeeHint') },
    ...(details.platformEntryFeeBps > 0
      ? [{ label: t('platformFee'), value: formatBps(details.platformEntryFeeBps), hint: t('platformFeeHint') }]
      : []),
    { label: t('closeFee'), value: formatBps(details.closeFeeBps), hint: t('closeFeeHint') },
    { label: t('leaderStake'), value: stake, hint: t('leaderStakeHint') },
    {
      label: t('stop'),
      value: drawdownStopOff(details.maxDrawdownBps) ? t('stopOff') : `−${formatBps(details.maxDrawdownBps)}`,
      hint: t('stopHint'),
    },
    {
      label: t('lockup'),
      value: details.lockupSeconds > 0 ? formatDuration(details.lockupSeconds) : t('noLockup'),
      hint: t('lockupHint'),
    },
    ...(details.liquidityBufferBps > 0
      ? [{ label: t('buffer'), value: formatBps(details.liquidityBufferBps), hint: t('bufferHint') }]
      : []),
    ...(platform && platform.shares > 0n
      ? [
          {
            label: t('platformShare'),
            value:
              details.sharePrice !== null
                ? `≈ ${formatUsd(sharesValue(platform.shares, details.sharePrice))}`
                : `${formatShares(platform.shares)}`,
            hint: t('platformShareHint', { shares: formatShares(platform.shares) }),
          },
        ]
      : []),
  ];

  return (
    <dl className={styles.terms}>
      {rows.map((row) => (
        <div
          key={row.label}
          className={styles.row}
          title={row.hint}
        >
          <dt>{row.label}</dt>
          <dd>{row.value}</dd>
        </div>
      ))}
    </dl>
  );
};

export default KeyTerms;
