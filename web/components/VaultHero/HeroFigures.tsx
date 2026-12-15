'use client';

import React, { type ReactNode } from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import type { HistoryPoint } from '@/lib/performance/metrics';
import { apr as aprOf, maxDrawdown, returnOver } from '@/lib/performance/metrics';
import type { CoreAccountView } from '@/lib/types/core';
import { accountFigures } from '@/lib/vaults/math';
import { formatCompactUsd, formatSignedFraction } from '@/lib/utils/format';

import styles from './HeroFigures.module.scss';

type Props = {
  /** The vault's value (ours: HyperEVM + Hyperliquid; Hyperliquid's: the account). */
  value: number | null;
  /** Second line under the value. */
  valueNote: ReactNode;
  points: HistoryPoint[];
  account: CoreAccountView | undefined;
  /** Shown with the position count (depositors). */
  holders: number | null;
  /** The vault's fees, as fractions; shown in place of funding, which then moves under unrealized PnL. */
  fees?: { performance: number | null; entry?: number; close?: number };
};

const signed = (value: number) => `${value >= 0 ? '+' : '−'}${formatCompactUsd(Math.abs(value))}`;
const tone = (value: number | null) => (value === null ? undefined : value >= 0 ? styles.up : styles.down);

const Cell: React.FC<{ label: string; value: ReactNode; note?: ReactNode; meter?: ReactNode }> = ({
  label,
  value,
  note,
  meter,
}) => (
  <div className={styles.cell}>
    <span className={styles.label}>{label}</span>
    <span className={styles.value}>{value}</span>
    {note ? <span className={styles.note}>{note}</span> : null}
    {meter}
  </div>
);

/** Eight figures of the vault on its hero: value, PnL, unrealized PnL, fees (or funding), exposure, leverage, margin. */
const HeroFigures: React.FC<Props> = ({ value, valueNote, points, account, holders, fees }) => {
  const t = useTranslations('HeroFigures');
  const positions = account?.positions ?? [];
  const totalPnl = points.at(-1)?.earned ?? null;
  const month = returnOver(points, 30 * 86_400);
  const yearly = aprOf(points);
  const f = accountFigures(positions, account?.accountValue ?? null, account?.marginUsed ?? 0);
  const { unrealized, inProfit, fundingKnown, funding, long, short, gross, net, leverage, usage } = f;
  const margin = f.roe;
  const nearest = f.nearestLiquidation ?? undefined;

  return (
    <div className={styles.grid}>
      <Cell
        label={t('value')}
        value={value === null ? '—' : formatCompactUsd(value)}
        note={valueNote}
      />
      <Cell
        label={t('totalPnl')}
        value={<span className={tone(totalPnl)}>{totalPnl === null ? '—' : signed(totalPnl)}</span>}
        note={
          <>
            <span>
              {t('roi30')} <strong className={tone(month)}>{formatSignedFraction(month, 1)}</strong>
            </span>
            <span>
              APR <strong className={tone(yearly)}>{formatSignedFraction(yearly, 1)}</strong>
            </span>
            <span>
              {t('drawdown')} <strong>{points.length ? `${(maxDrawdown(points) * 100).toFixed(1)}%` : '—'}</strong>
            </span>
          </>
        }
      />
      <Cell
        label={t('unrealized')}
        value={<span className={tone(account ? unrealized : null)}>{account ? signed(unrealized) : '—'}</span>}
        note={
          positions.length ? (
            <>
              <span>
                ROE <strong className={tone(unrealized)}>{formatSignedFraction(margin)}</strong>
              </span>
              <span>{t('inProfit', { count: inProfit })}</span>
              <span>{t('inLoss', { count: positions.length - inProfit })}</span>
              {fees && fundingKnown ? (
                <span>
                  {t('funding')} <strong className={tone(funding)}>{signed(funding)}</strong>
                </span>
              ) : null}
            </>
          ) : (
            t('noPositions')
          )
        }
      />
      {fees ? (
        <Cell
          label={t('performanceFee')}
          value={fees.performance === null ? '—' : `${+(fees.performance * 100).toFixed(2)}%`}
          note={
            fees.entry !== undefined || fees.close !== undefined ? (
              <>
                {fees.entry !== undefined ? (
                  <span>
                    {t('entryFee')} <strong>{+(fees.entry * 100).toFixed(2)}%</strong>
                  </span>
                ) : null}
                {fees.close !== undefined ? (
                  <span>
                    {t('closeFee')} <strong>{+(fees.close * 100).toFixed(2)}%</strong>
                  </span>
                ) : null}
              </>
            ) : (
              t('onProfit')
            )
          }
        />
      ) : (
        <Cell
          label={t('funding')}
          value={<span className={tone(fundingKnown ? funding : null)}>{fundingKnown ? signed(funding) : '—'}</span>}
          note={t('fundingNote')}
        />
      )}
      <Cell
        label={t('positionValue')}
        value={account ? formatCompactUsd(gross) : '—'}
        note={
          <>
            <span>{t('positions', { count: positions.length })}</span>
            {holders !== null ? <span>{t('holders', { count: holders })}</span> : null}
          </>
        }
      />
      <Cell
        label={t('netExposure')}
        value={
          gross === 0 ? (
            '—'
          ) : (
            <>
              <span className={clsx(styles.prefix, net >= 0 ? styles.up : styles.down)}>
                {net >= 0 ? t('netLong') : t('netShort')}
              </span>
              <span className={net >= 0 ? styles.up : styles.down}>{formatCompactUsd(Math.abs(net))}</span>
            </>
          )
        }
        note={
          <>
            <span>
              {t('long')} <strong>{formatCompactUsd(long)}</strong>
            </span>
            <span>
              {t('short')} <strong>{formatCompactUsd(short)}</strong>
            </span>
          </>
        }
        meter={
          <span className={clsx(styles.split, gross === 0 && styles.idle)}>
            <span style={{ width: `${gross ? (long / gross) * 100 : 50}%` }} />
          </span>
        }
      />
      <Cell
        label={t('leverage')}
        value={
          leverage === null ? (
            '—'
          ) : (
            <>
              {leverage.toFixed(2)}
              <span className={styles.unit}>x</span>
            </>
          )
        }
        note={
          <>
            {t('nearestLiq')} <strong>{nearest === undefined ? '—' : `${(nearest * 100).toFixed(1)}%`}</strong>
          </>
        }
        meter={
          <span className={styles.meter}>
            <span style={{ width: `${Math.min(100, ((leverage ?? 0) / 10) * 100)}%` }} />
          </span>
        }
      />
      <Cell
        label={t('marginUsage')}
        value={usage === null ? '—' : `${(usage * 100).toFixed(1)}%`}
        note={
          <>
            {t('withdrawable')} <strong>{account ? formatCompactUsd(account.withdrawable) : '—'}</strong>
          </>
        }
        meter={
          <span className={styles.meter}>
            <span style={{ width: `${Math.min(100, (usage ?? 0) * 100)}%` }} />
          </span>
        }
      />
    </div>
  );
};

export default HeroFigures;
