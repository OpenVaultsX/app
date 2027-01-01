import { describe, expect, it } from 'vitest';

import { chartGeometry, hoverTip, PAD } from './useShareChart';

const DAY = 86_400;
const base = { format: (v: number) => v.toFixed(2), relative: false, zero: false, dated: true };
const points = (...values: number[]) => values.map((value, i) => ({ time: 1_700_000_000 + i * DAY, value }));

describe('chartGeometry', () => {
  it('draws nothing from fewer than two points', () => {
    expect(chartGeometry({ ...base, points: points(1) }, 400, 200)).toBeNull();
  });

  it('spans the plot from the first point to the last, and takes its colour from the direction', () => {
    const g = chartGeometry({ ...base, points: points(1, 3, 2) }, 400, 200)!;
    expect(g.x(g.series[0].time, 0)).toBe(PAD.l);
    expect(g.x(g.series[2].time, 2)).toBe(400 - PAD.r);
    expect(g.up).toBe(true);
    expect(chartGeometry({ ...base, points: points(3, 1) }, 400, 200)!.up).toBe(false);
  });

  it('in relative mode shows the change from the first point; with zero, the sign of the last value', () => {
    const g = chartGeometry({ ...base, relative: true, zero: true, points: points(100, 90) }, 400, 200)!;
    expect(g.series[g.series.length - 1].value).toBeCloseTo(-0.1);
    expect(g.up).toBe(false);
    expect(g.floor).toBeCloseTo(g.y(0));
  });
});

describe('hoverTip', () => {
  it('reads out the point under the pointer and keeps the tip inside the plot', () => {
    const g = chartGeometry({ ...base, points: points(1, 2, 3) }, 400, 200)!;
    expect(hoverTip(g, null, true)).toEqual({ at: null, tip: '', tipW: 14, tipX: 0 });
    const last = hoverTip(g, 2, false);
    expect(last.tip).toBe('3.00');
    expect(last.tipX + last.tipW).toBeLessThanOrEqual(400 - PAD.r);
    expect(hoverTip(g, 0, false).tipX).toBe(PAD.l);
  });
});
