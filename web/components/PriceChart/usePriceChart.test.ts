import { describe, expect, it } from 'vitest';

import type { Fill } from '@/lib/hooks/useFills';

import { fillMarkers } from './usePriceChart';

const colors = { positive: 'green', negative: 'red', warning: 'amber' };
const fill = (seconds: number, side: 'B' | 'A', liquidation = false): Fill =>
  ({ time: seconds * 1000, side, liquidation }) as Fill;

describe('fillMarkers', () => {
  const bars = [100, 200, 300];

  it('puts one mark per candle and side: buys under the candle, sells over it', () => {
    const marks = fillMarkers([fill(250, 'A'), fill(210, 'B'), fill(220, 'B'), fill(120, 'B')], bars, colors);
    expect(marks.map((m) => [m.time, m.text, m.position, m.color])).toEqual([
      [100, 'B', 'belowBar', 'green'],
      [200, 'S', 'aboveBar', 'red'],
      [200, 'B', 'belowBar', 'green'],
    ]);
  });

  it('marks a liquidation apart as L, and leaves out fills before the first candle or without a time', () => {
    const marks = fillMarkers(
      [fill(50, 'B'), { ...fill(0, 'B'), time: null } as unknown as Fill, fill(300, 'A', true), fill(999, 'A')],
      bars,
      colors,
    );
    expect(marks.map((m) => [m.time, m.text, m.color])).toEqual([
      [300, 'L', 'amber'],
      [300, 'S', 'red'],
    ]);
  });
});
