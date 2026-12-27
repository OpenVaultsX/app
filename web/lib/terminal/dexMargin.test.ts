import { describe, expect, it } from 'vitest';

import { hip3Asset } from '@/lib/types/market';

import { agentMoveParams, contractMoveArgs, dexApiName, normalizeUsdcAmount, usdcToken, usdcUnits } from './dexMargin';

const vault = '0x1111111111111111111111111111111111111111';
const token = 'USDC:0x6d1e7cde53ba9467b783cb7c530ce054';

describe('normalizeUsdcAmount', () => {
  it('keeps a plain amount and trims zeros', () => {
    expect(normalizeUsdcAmount('100')).toBe('100');
    expect(normalizeUsdcAmount(' 0100.500 ')).toBe('100.5');
    expect(normalizeUsdcAmount('.5')).toBe('0.5');
    expect(normalizeUsdcAmount('12.')).toBe('12');
    expect(normalizeUsdcAmount('1,25')).toBe('1.25');
  });

  it('cuts to USDC decimals', () => {
    expect(normalizeUsdcAmount('1.23456789')).toBe('1.234567');
  });

  it('refuses zero, empty and non-numbers', () => {
    for (const bad of ['', ' ', '0', '0.000', '.', '-1', '1e3', 'abc', '1.2.3']) {
      expect(normalizeUsdcAmount(bad), bad).toBeNull();
    }
  });

  it('matches the SDK amount format', () => {
    // The SDK's UnsignedDecimal: digits, optional fraction, nothing else.
    for (const ok of ['1', '0.5', '123.456', '1000000']) {
      expect(normalizeUsdcAmount(ok)).toMatch(/^[0-9]+(\.[0-9]+)?$/);
    }
  });
});

describe('usdcUnits', () => {
  it('scales to 6 decimals', () => {
    expect(usdcUnits('100')).toBe(100_000_000n);
    expect(usdcUnits('0.5')).toBe(500_000n);
    expect(usdcUnits('1.234567')).toBe(1_234_567n);
    expect(usdcUnits(null)).toBeNull();
  });
});

describe('dexApiName', () => {
  it('reads the dex prefix of a HIP-3 coin', () => {
    expect(dexApiName({ kind: 'perp', coin: 'xyz:GOLD' })).toBe('xyz');
    expect(dexApiName({ kind: 'perp', coin: 'BTC' })).toBeNull();
    expect(dexApiName({ kind: 'spot', coin: '@107' })).toBeNull();
  });
});

describe('usdcToken', () => {
  it('names USDC by its token id', () => {
    expect(
      usdcToken([
        { name: 'PURR', tokenId: '0xc1fb593aeffbeb02f85e0308e9956a90' },
        { name: 'USDC', tokenId: '0x6d1e7cde53ba9467b783cb7c530ce054' },
      ]),
    ).toBe(token);
    expect(usdcToken([{ name: 'PURR', tokenId: '0xc1fb593aeffbeb02f85e0308e9956a90' }])).toBeNull();
  });
});

describe('agentMoveParams', () => {
  it('moves from the main dex to the HIP-3 dex, destination the vault itself', () => {
    expect(agentMoveParams({ vault, dex: 'xyz', toDex: true, amount: '25.5', token })).toEqual({
      destination: vault,
      sourceDex: '',
      destinationDex: 'xyz',
      token,
      amount: '25.5',
    });
  });

  it('moves back to the main dex', () => {
    expect(agentMoveParams({ vault, dex: 'xyz', toDex: false, amount: '7', token })).toEqual({
      destination: vault,
      sourceDex: 'xyz',
      destinationDex: '',
      token,
      amount: '7',
    });
  });
});

describe('contractMoveArgs', () => {
  it('takes the dex index of the market and 6-decimal units', () => {
    expect(contractMoveArgs({ asset: hip3Asset(3, 7) }, 100_000_000n, true)).toEqual([3, 100_000_000n, true]);
    expect(contractMoveArgs({ asset: hip3Asset(1, 0) }, 500_000n, false)).toEqual([1, 500_000n, false]);
  });
});
