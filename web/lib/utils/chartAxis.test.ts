import { describe, expect, it } from 'vitest';

import { dateTicks, formatAxisDate, formatAxisPercent, formatAxisUsd, formatHoverDate, niceTicks } from './chartAxis';

const DAY = 86_400;

describe('niceTicks', () => {
  it('picks round steps with at most four ticks, zero included', () => {
    expect(niceTicks(0, 0.5)).toEqual([0, 0.2, 0.4]);
    expect(niceTicks(-0.03, 0.17)).toEqual([0, 0.05, 0.1, 0.15]);
    expect(niceTicks(0, 1.785)).toEqual([0, 0.5, 1, 1.5]);
  });

  it('uses 2.5 steps when they fit better', () => {
    expect(niceTicks(0, 0.08)).toEqual([0, 0.025, 0.05, 0.075]);
  });

  it('handles dollar ranges and losses', () => {
    expect(niceTicks(-12_000, 51_000)).toEqual([0, 20_000, 40_000]);
    expect(niceTicks(150_000, 212_000)).toEqual([160_000, 180_000, 200_000]);
  });

  it('gives one tick for a flat range and none for a broken one', () => {
    expect(niceTicks(1, 1)).toEqual([1]);
    expect(niceTicks(2, 1)).toEqual([]);
  });
});

describe('formatAxisPercent', () => {
  it('prints the change from the start with the step’s decimals', () => {
    const ticks = [0, 0.2, 0.4];
    expect(ticks.map((v) => formatAxisPercent(v, ticks))).toEqual(['0%', '+20%', '+40%']);
    const fine = [0, 0.025, 0.05];
    expect(fine.map((v) => formatAxisPercent(v, fine))).toEqual(['0%', '+2.5%', '+5.0%']);
    expect(formatAxisPercent(-0.05, [-0.05, 0])).toBe('−5%');
    expect(formatAxisPercent(40.9, [0, 20, 40])).toBe('+4,090%');
  });
});

describe('formatAxisUsd', () => {
  it('prints compact dollars, signed for PnL', () => {
    expect(formatAxisUsd(12_000)).toBe('$12K');
    expect(formatAxisUsd(1_250_000)).toBe('$1.3M');
    expect(formatAxisUsd(850)).toBe('$850');
    expect(formatAxisUsd(-5_000)).toBe('−$5K');
    expect(formatAxisUsd(20_000, true)).toBe('+$20K');
    expect(formatAxisUsd(0, true)).toBe('$0');
  });
});

describe('dates', () => {
  const t = Date.UTC(2026, 10, 23, 12) / 1000;

  it('labels a month-long window by day', () => {
    expect(formatAxisDate(t, 30 * DAY)).toBe('23 Nov');
    expect(formatHoverDate(t, 30 * DAY)).toBe('23 Nov');
  });

  it('labels a long window by month and full year', () => {
    expect(formatAxisDate(t, 400 * DAY)).toBe('Nov 2026');
    expect(formatHoverDate(t, 400 * DAY)).toBe('23 Nov 2026');
  });

  it('spaces the four dates evenly in time, whatever the sampling', () => {
    expect(dateTicks(0, 90 * DAY)).toEqual([0, 30 * DAY, 60 * DAY, 90 * DAY]);
    expect(dateTicks(100, 100)).toEqual([100]);
  });
});
