import { describe, expect, it } from 'vitest';

import { annualise, apr, returnOver, sinceStart } from './returns.ts';
import { DAY, MONTH, WEEK, YEAR } from './thresholds.ts';

// An index sampled unevenly: weekly far back, then finer in the last days (21 days of record).
const history = [
  { time: 0, value: 1 },
  { time: 7 * DAY, value: 1.1 },
  { time: 14 * DAY, value: 1.0 },
  { time: 20 * DAY, value: 1.25 },
  { time: 20.5 * DAY, value: 1.2 },
  { time: 21 * DAY, value: 1.32 },
];

describe('returnOver', () => {
  it('measures from the last point at or before the window start to the last point', () => {
    expect(returnOver(history, { windowS: DAY })).toBeCloseTo(1.32 / 1.25 - 1, 12);
    expect(returnOver(history, { windowS: WEEK })).toBeCloseTo(1.32 / 1.0 - 1, 12);
    expect(returnOver(history, { windowS: 10 * DAY })).toBeCloseTo(1.32 / 1.1 - 1, 12);
  });

  it('shows no figure for a window longer than the record (a young vault is "—", never the since-launch figure)', () => {
    expect(returnOver(history, { windowS: MONTH })).toBeNull();
    expect(returnOver(history, { windowS: 21 * DAY })).toBeCloseTo(0.32, 12); // exactly the record: measured
    expect(returnOver(history, { windowS: 21 * DAY + 1 })).toBeNull();
  });

  it('takes the whole record for a null window', () => {
    expect(returnOver(history, { windowS: null })).toBeCloseTo(0.32, 12);
    expect(sinceStart(history)).toBeCloseTo(0.32, 12);
  });

  it('anchors at the last point by default and at a given time when asked', () => {
    // Anchored at a time a day after the record ends, the 24-hour window starts at day 21: the last point itself.
    expect(returnOver(history, { windowS: DAY, anchor: 22 * DAY })).toBeCloseTo(0, 12);
    expect(returnOver(history, { windowS: 2 * DAY, anchor: 22 * DAY })).toBeCloseTo(1.32 / 1.25 - 1, 12);
  });

  it('has no figure under two points or from a start at or below zero', () => {
    expect(returnOver([], { windowS: DAY })).toBeNull();
    expect(returnOver([{ time: 0, value: 1 }], { windowS: null })).toBeNull();
    expect(
      returnOver(
        [
          { time: 0, value: 0 },
          { time: DAY, value: 1 },
        ],
        { windowS: null },
      ),
    ).toBeNull();
  });
});

describe('apr and annualise', () => {
  it('scales a return to a year without compounding', () => {
    expect(annualise(0.1, MONTH)).toBeCloseTo(0.1 * (YEAR / MONTH), 12);
    expect(annualise(0.1, 0)).toBeNull();
  });

  it('annualises the last 30 days, or the whole record when younger but at least a day old', () => {
    const points = [
      { time: 0, value: 1 },
      { time: 10 * DAY, value: 1.2 },
      { time: 20 * DAY, value: 0.9 },
      { time: 30 * DAY, value: 1.1 },
    ];
    expect(apr(points)).toBeCloseTo(0.1 * (365 / 30), 10);
    expect(apr(history)).toBeCloseTo(0.32 * (365 / 21), 10);
    expect(
      apr([
        { time: 0, value: 1 },
        { time: DAY / 2, value: 1.01 },
      ]),
    ).toBeNull();
  });
});
