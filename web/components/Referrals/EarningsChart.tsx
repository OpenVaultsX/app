'use client';

import React from 'react';

import { roundTop } from '@/lib/math/forecast';
import { earnedBy, type FeeKind, type ReferralEarnings } from '@/lib/referrals/earnings';
import { formatAxisUsd } from '@/lib/utils/chartAxis';
import DotColumns, { type DotSegment } from '@/ui/DotBar/DotColumns';

import styles from './Referrals.module.scss';

/** How bright each fee kind's dots are, in the accent; the marks before the table's rows use the same (Referrals
 *  .breakdown [data-part]). From the foot of a column up. */
export const PART_ALPHA: Record<FeeKind, number> = { creation: 0.4, trading: 0.65, performance: 1, entry: 0.25 };
const STACK: FeeKind[] = ['creation', 'trading', 'performance', 'entry'];

type Props = {
  earnings: ReferralEarnings;
  /** Written where the binding ends. */
  endText: string;
  startText: string;
};

/**
 * What the code has brought by each month of the binding, in the dots of the site's bars (ui/DotBar/DotColumns):
 * the creation fee's part from day one, the rest growing until the binding ends, then flat and dimmer for one more
 * month, so that the stop shows. A line marks the end. The figures are in the table beside it.
 */
const EarningsChart: React.FC<Props> = ({ earnings, endText, startText }) => {
  const rows = 20;
  /** Months drawn: the binding and one after it. */
  const span = Math.ceil(earnings.months) + 1;
  const end = earnings.months / span;
  const top = roundTop(Math.max(1, earnings.total));
  const up = rows - 1;
  const high = (usd: number) => (usd <= 0 ? 0 : Math.max(1, Math.round((usd * up) / top)));
  const segment = (colour: string, alpha: number, from: number, to: number): DotSegment => ({
    from,
    to,
    colour,
    alpha,
  });
  const columns = (count: number) => {
    const marker = Math.min(count - 1, Math.floor(end * count));
    return Array.from({ length: count }, (_, col) => {
      const month = ((col + 0.5) / count) * span;
      const at = earnedBy(earnings, month);
      const lit = month > earnings.months ? 0.42 : 1;
      const segments = [
        segment('--color-accent', 0.1, 0, up),
        segment('--color-text', 0.3, up, rows),
        ...(col === marker ? [segment('--color-text', 0.3, 0, rows)] : []),
      ];
      let foot = up;
      for (const kind of STACK) {
        const h = Math.min(foot, high(at[kind]));
        if (h > 0) segments.push(segment('--color-accent', PART_ALPHA[kind] * lit, foot - h, foot));
        foot -= h;
      }
      return segments;
    });
  };
  const scale = earnings.total > 0 ? [top, top / 2] : [];

  return (
    <div className={styles.chart}>
      <DotColumns
        rows={rows}
        columns={columns}
        className={styles.dots}
      >
        {scale.map((usd) => (
          <span
            key={usd}
            style={{ top: `${(100 * Math.round(up * (1 - usd / top))) / rows}%` }}
          >
            {formatAxisUsd(usd)}
          </span>
        ))}
      </DotColumns>
      <div
        className={styles.axis}
        aria-hidden="true"
      >
        <span>{startText}</span>
        <span style={{ '--at': end } as React.CSSProperties}>{endText}</span>
      </div>
    </div>
  );
};

export default EarningsChart;
