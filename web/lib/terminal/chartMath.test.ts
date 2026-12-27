import { describe, expect, it } from 'vitest';

import { changeDecimals, formatDuration, intervalSeconds, measure } from './chartMath';

describe('measure', () => {
  it('gives the change, the percent and the candles between two points', () => {
    const m = measure({ price: 100, bar: 10 }, { price: 103, bar: 22.4 }, 900);
    expect(m.change).toBe(3);
    expect(m.pct).toBeCloseTo(3, 9);
    expect(m.bars).toBe(12);
    expect(m.seconds).toBe(12 * 900);
  });

  it('is signed when measured backwards and down', () => {
    const m = measure({ price: 200, bar: 30 }, { price: 150, bar: 20 }, 60);
    expect(m.change).toBe(-50);
    expect(m.pct).toBe(-25);
    expect(m.bars).toBe(-10);
    expect(m.seconds).toBe(600);
  });

  it('has no percent from a zero price', () => {
    expect(measure({ price: 0, bar: 0 }, { price: 1, bar: 1 }, 60).pct).toBe(0);
  });
});

describe('intervalSeconds', () => {
  it('reads Hyperliquid candle intervals', () => {
    expect(intervalSeconds('1m')).toBe(60);
    expect(intervalSeconds('15m')).toBe(900);
    expect(intervalSeconds('4h')).toBe(14400);
    expect(intervalSeconds('1d')).toBe(86400);
    expect(intervalSeconds('1w')).toBe(604800);
    expect(intervalSeconds('nonsense')).toBe(60);
  });
});

describe('formatDuration', () => {
  it('writes a span in two units at most', () => {
    expect(formatDuration(0)).toBe('0m');
    expect(formatDuration(45 * 60)).toBe('45m');
    expect(formatDuration(3 * 3600 + 15 * 60)).toBe('3h 15m');
    expect(formatDuration(3 * 3600)).toBe('3h');
    expect(formatDuration(2 * 86400 + 4 * 3600 + 30 * 60)).toBe('2d 4h');
    expect(formatDuration(-7 * 86400)).toBe('7d');
  });
});

describe('changeDecimals', () => {
  it('shows more decimals for small prices', () => {
    expect(changeDecimals(97000)).toBe(2);
    expect(changeDecimals(25.5)).toBe(4);
    expect(changeDecimals(0.0123)).toBe(6);
  });
});
