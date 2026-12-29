import { describe, expect, it } from 'vitest';

import {
  formatDrawdown,
  formatDuration,
  formatMultiple,
  formatPrice,
  formatSignedFraction,
  formatSignedUsd,
  formatPlainUsd,
  formatUsdValue,
  formatWholeUsd,
  parseAmount,
  sharesToNumber,
  usdcToNumber,
} from './format';

describe('number formatting', () => {
  it('signs gains and losses with a true minus, and leaves zero unsigned', () => {
    expect(formatSignedUsd(1204.5)).toBe('+$1,204.50');
    expect(formatSignedUsd(-88)).toBe('−$88.00');
    expect(formatSignedUsd(0)).toBe('$0.00');
    expect(formatSignedUsd(41_100, true)).toBe('+$41.1K');
    expect(formatSignedUsd(-950, true)).toBe('−$950.00');
  });

  it('shows fractions as signed percents', () => {
    expect(formatSignedFraction(0.0123)).toBe('+1.23%');
    expect(formatSignedFraction(-0.012, 1)).toBe('−1.2%');
    expect(formatSignedFraction(0)).toBe('0.00%');
    expect(formatSignedFraction(null)).toBe('—');
  });

  it('gives prices fewer decimals the larger they are', () => {
    expect(formatPrice(96_543.21)).toBe('96,543.2');
    expect(formatPrice(25.123456)).toBe('25.1235');
    expect(formatPrice(0.000123456)).toBe('0.000123');
  });

  it('formats dollars', () => {
    expect(formatUsdValue(1234.5)).toBe('$1,234.50');
    expect([190, 2.5].map(formatPlainUsd)).toEqual(['$190', '$2.50']);
    expect(formatWholeUsd(1204.6)).toBe('$1,205');
    expect([1204.6, -88.4, -0.4].map((value) => formatWholeUsd(value, true))).toEqual(['+$1,205', '−$88', '$0']);
  });

  it('reads typed amounts, treating empty or bad input as zero', () => {
    expect(parseAmount('1.5', 6)).toBe(1_500_000n);
    expect(parseAmount('', 6)).toBe(0n);
    expect(parseAmount('abc', 6)).toBe(0n);
    expect(parseAmount('1', 18)).toBe(10n ** 18n);
  });
});

describe('vault figures', () => {
  it('turns USDC and share units into plain numbers', () => {
    expect(usdcToNumber(1_234_560_000n)).toBe(1234.56);
    expect(sharesToNumber(15n * 10n ** 17n)).toBe(1.5);
  });

  it('shows a drawdown with a true minus, and none as a dash', () => {
    expect(formatDrawdown(0.124)).toBe('−12.4%');
    expect(formatDrawdown(0)).toBe('—');
    expect(formatDrawdown(null)).toBe('—');
  });

  it('shows a multiple of the vault value', () => {
    expect(formatMultiple(1.234)).toBe('1.23x');
    expect(formatMultiple(null)).toBe('—');
  });

  it('leaves a zero second unit out of a duration', () => {
    expect(formatDuration(86_400)).toBe('1d');
    expect(formatDuration(180 * 86_400)).toBe('180d');
    expect(formatDuration(86_400 + 4 * 3600)).toBe('1d 4h');
    expect(formatDuration(7200)).toBe('2h');
    expect(formatDuration(3 * 3600 + 12 * 60)).toBe('3h 12m');
    expect(formatDuration(45)).toBe('45s');
  });
});
