'use client';

import React from 'react';

import { leaderYear, roundTop, type EarningTerms, type Year } from '@/lib/math/forecast';
import { formatAxisUsd } from '@/lib/utils/chartAxis';
import DotColumns, { type DotSegment } from '@/ui/DotBar/DotColumns';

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
 * What the leader gets in a year, in the dots of the site's bars (ui/DotBar/DotColumns): a column for every value of
 * the slider under it, their own deposit's gain at its foot and the fee on top, a loss below the line at zero. The
 * figures stand beside it as text.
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

  const [gain, loss, light] = ['--color-accent', '--color-negative', '--color-text'];
  const segment = (colour: string, alpha: number, from: number, to: number): DotSegment => ({
    from,
    to,
    colour,
    alpha,
  });
  // Anything but zero shows.
  const high = (usd: number) => (usd === 0 ? 0 : Math.max(1, Math.round((Math.abs(usd) * up) / top)));
  const columns = (cols: number) => {
    const at = Math.min(cols - 1, Math.floor(chosen * cols));
    return Array.from({ length: cols }, (_, col) => {
      const { terms, year } = along((col + 0.5) / cols);
      const now = leaderYear(terms, year);
      const lit = col <= at ? 1 : 0.42;
      const all = high(now.total);
      const own = now.total > 0 ? Math.round((all * Math.max(0, now.own + now.entry)) / now.total) : 0;
      return [
        segment(gain, 0.1, 0, up),
        segment(light, 0.3, up, up + 1),
        segment(gain, 0.1, up + 1, rows),
        ...(now.total < 0
          ? [segment(loss, 0.85 * lit, up + 1, up + 1 + all)]
          : [segment(gain, 0.45 * lit, up - own, up), segment(gain, lit, up - all, up - own)]),
      ];
    });
  };

  return (
    <DotColumns
      rows={rows}
      columns={columns}
      className={styles.chart}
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
  );
};

export default YearChart;
