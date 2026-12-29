import { describe, expect, it } from 'vitest';

import {
  formatCoinAmount,
  formatDate,
  formatDateTime,
  formatDrawdown,
  formatDuration,
  formatFundingRate,
  formatMultiple,
  formatPct,
  formatPrice,
  formatSignedFraction,
  formatSignedUsd,
  formatUsdValue,
  formatWholeUsd,
  parseAmount,
  formatSharePriceValue,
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

  it('formats whole dollars without cents', () => {
    expect(formatWholeUsd(1204.5)).toBe('$1,205');
    expect(formatWholeUsd(999.4)).toBe('$999');
  });

  it('formats dollars', () => {
    expect(formatUsdValue(1234.5)).toBe('$1,234.50');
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

describe('amounts and moments', () => {
  it('shows a coin amount exactly, grouped, with the decimals asked for', () => {
    expect(formatCoinAmount(0.00005)).toBe('0.00005');
    expect(formatCoinAmount(1234567.5)).toBe('1,234,567.5');
    expect(formatCoinAmount(1234.567, 2)).toBe('1,234.57');
    expect(formatCoinAmount(12)).toBe('12');
  });

  it('writes a share price with four decimals, a funding rate with four, a percent change signed', () => {
    expect(formatSharePriceValue(1.02346)).toBe('$1.0235');
    expect(formatFundingRate(0.0000125)).toBe('0.0013%');
    expect(formatFundingRate(-0.0001)).toBe('-0.0100%');
    expect(formatPct(2.5)).toBe('+2.50%');
    expect(formatPct(-0.4)).toBe('-0.40%');
  });

  it('shows a moment as day, month and time', () => {
    expect(formatDateTime(Date.UTC(2026, 11, 12, 14, 3, 27))).toMatch(/^12 Dec, \d{2}:\d{2}:\d{2}$/);
  });

  it('shows a date with its year', () => {
    expect(formatDate(Date.UTC(2026, 11, 12, 12))).toBe('12 Dec 2026');
  });
});
