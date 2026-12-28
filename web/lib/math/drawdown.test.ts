import { describe, expect, it } from 'vitest';

import { drawdownPath, maxDrawdown, windowDrawdown } from './drawdown.ts';
import { DAY } from './thresholds.ts';

const line = [
  { time: 0, value: 1 },
  { time: 10 * DAY, value: 1.2 },
  { time: 20 * DAY, value: 0.9 },
  { time: 30 * DAY, value: 1.1 },
  { time: 40 * DAY, value: 1.05 },
];

describe('maxDrawdown', () => {
  it('measures the deepest fall from a peak over the whole line', () => {
    expect(maxDrawdown(line)).toBeCloseTo(0.25, 12); // 1.2 → 0.9
  });

  it('is zero for a line that never fell and null under two points', () => {
    expect(maxDrawdown([{ time: 0, value: 1 }])).toBeNull();
    expect(
      maxDrawdown([
        { time: 0, value: 1 },
        { time: 1, value: 2 },
      ]),
    ).toBe(0);
  });

  it('skips points at or below zero (an empty record pads with zeros)', () => {
    expect(
      maxDrawdown([
        { time: 0, value: 0 },
        { time: 1, value: 1 },
        { time: 2, value: 0.8 },
      ]),
    ).toBeCloseTo(0.2, 12);
  });
});

describe('windowDrawdown', () => {
  it('measures the fall inside the window ending at the last point', () => {
    expect(windowDrawdown(line, 10 * DAY)).toBeCloseTo(1 - 1.05 / 1.1, 12);
    expect(windowDrawdown(line, 30 * DAY)).toBeCloseTo(0.25, 12);
  });

  it('anchors at a given time when asked and is null under two points', () => {
    expect(windowDrawdown(line, 10 * DAY, 20 * DAY)).toBeCloseTo(0.25, 12);
    expect(windowDrawdown([{ time: 0, value: 1 }], DAY)).toBeNull();
  });
});

describe('drawdownPath', () => {
  it('gives each point its fall from the peak so far', () => {
    expect(drawdownPath(line).map((p) => Number(p.value.toFixed(6)))).toEqual(
      [0, 0, 0.25, 1 - 1.1 / 1.2, 1 - 1.05 / 1.2].map((v) => Number(v.toFixed(6))),
    );
  });
});
