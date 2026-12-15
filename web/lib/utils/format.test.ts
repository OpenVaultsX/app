import { describe, expect, it } from 'vitest';

import { formatPrice, formatSignedFraction, formatSignedUsd, formatUsdValue, parseAmount } from './format';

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
  });

  it('reads typed amounts, treating empty or bad input as zero', () => {
    expect(parseAmount('1.5', 6)).toBe(1_500_000n);
    expect(parseAmount('', 6)).toBe(0n);
    expect(parseAmount('abc', 6)).toBe(0n);
    expect(parseAmount('1', 18)).toBe(10n ** 18n);
  });
});
