import { describe, expect, it } from 'vitest';

import { formatPrice, formatSize, marketPrice, toCoreWriterUnits } from './precision';

describe('formatSize', () => {
  it('truncates to szDecimals', () => {
    expect(formatSize(1.23456, 3)).toBe('1.234');
    expect(formatSize(2, 2)).toBe('2');
    expect(formatSize(0.1 + 0.2, 1)).toBe('0.3');
  });
});

describe('formatPrice', () => {
  it('keeps 5 significant figures and the decimal limit', () => {
    expect(formatPrice(97123.456, 5, 'perp')).toBe('97123');
    expect(formatPrice(25.123456, 2, 'perp')).toBe('25.123');
    expect(formatPrice(0.000123456, 0, 'spot')).toBe('0.00012346');
    expect(formatPrice(42, 2, 'perp')).toBe('42');
  });
});

describe('marketPrice', () => {
  it('moves the mid in the trade direction', () => {
    expect(marketPrice(100, true, 0.01, 2, 'perp')).toBe('101');
    expect(marketPrice(100, false, 0.01, 2, 'perp')).toBe('99');
  });
});

describe('toCoreWriterUnits', () => {
  it('scales by 1e8', () => {
    expect(toCoreWriterUnits('25')).toBe(2_500_000_000n);
    expect(toCoreWriterUnits('0.5')).toBe(50_000_000n);
    expect(toCoreWriterUnits('97123.123456789')).toBe(9_712_312_345_678n);
  });
});
