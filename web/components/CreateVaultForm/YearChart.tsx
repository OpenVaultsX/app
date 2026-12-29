'use client';

import React from 'react';

import { formatAxisUsd } from '@/lib/utils/chartAxis';
import { rowsHeight } from '@/ui/DotBar/cells';
import { useDots } from '@/ui/DotBar/useDots';

import { leaderYear, roundTop, type EarningTerms, type Year } from '@/lib/math/forecast';
import styles from './YearChart.module.scss';

/** One year to work out: the vault's terms and what happens in it. */
type Case = { terms: EarningTerms; year: Year };

type Props = {
  /** The year at a place along the chart, from 0 at its left to 1 at its right. */
  along: (place: number) => Case;
  /** The place of the one chosen on the slider under it. */
  chosen: number;
  /** Lower and without a scale: what the columns come to is said beside it. */
  low?: boolean;
};

/**
 * What the leader gets in a year, in the dots of the site's bars: a column for every value of the slider under it,
 * their own deposit's gain at its foot and the fee on top, a loss below the line at zero. The figures stand beside it
 * as text.
 */
const YearChart: React.FC<Props> = ({ along, chosen, low }) => {
  const rows = low ? 15 : 25;
  const total = ({ terms, year }: Case) => leaderYear(terms, year).total;
  const ends = [along(0), along(1)];
  // The scale of a gain, for a loss too: it then takes as little room as it is next to what a gain would bring.
  const gains = ends.map(({ terms, year }) =>
    total({ terms, year: { ...year, resultPct: Math.max(1, Math.abs(year.resultPct)) } }),
  );
  const best = Math.max(1, ...gains);
  const top = low ? best : roundTop(best);
  const worst = -Math.min(0, ...ends.map(total));
  const down = Math.max(low ? 0 : 3, worst && Math.ceil((worst * (rows - 1) + top) / (worst + top)));
  const up = rows - 1 - down;
  // A figure of the scale is written over the dots at the left, as long as the columns there stay under it.
  const left = total(along(0.15));
  const scale = low ? [] : [top, top / 2].filter((usd) => left * up < usd * up - 4 * top);

  const { box, canvas } = useDots(rows, (dots, cols, colour) => {
    const [gain, loss, light] = ['--color-accent', '--color-negative', '--color-text'].map(colour);
    const paint = (fill: string, alpha: number, col: number, from: number, to: number) => {
      dots.ctx.fillStyle = fill;
      dots.ctx.globalAlpha = alpha;
      dots.fill(col, from, to);
    };
    // Anything but zero shows.
    const high = (usd: number) => (usd === 0 ? 0 : Math.max(1, Math.round((Math.abs(usd) * up) / top)));
    const at = Math.min(cols - 1, Math.floor(chosen * cols));
    for (let col = 0; col < cols; col++) {
      const { terms, year } = along((col + 0.5) / cols);
      const now = leaderYear(terms, year);
      const lit = col <= at ? 1 : 0.42;
      paint(gain, 0.1, col, 0, up);
      paint(light, 0.3, col, up, up + 1);
      paint(gain, 0.1, col, up + 1, rows);
      const all = high(now.total);
      if (now.total < 0) {
        paint(loss, 0.85 * lit, col, up + 1, up + 1 + all);
      } else {
        const own = now.total > 0 ? Math.round((all * Math.max(0, now.own + now.entry)) / now.total) : 0;
        paint(gain, 0.45 * lit, col, up - own, up);
        paint(gain, lit, col, up - all, up - own);
      }
    }
  });

  return (
    <span
      ref={box}
      className={styles.chart}
      style={{ minHeight: rowsHeight(rows) }}
      aria-hidden="true"
    >
      <canvas ref={canvas} />
      {scale.map((usd) => (
        <span
          key={usd}
          style={{ top: `${(100 * Math.round(up * (1 - usd / top))) / rows}%` }}
        >
          {formatAxisUsd(usd)}
        </span>
      ))}
    </span>
  );
};

export default YearChart;
