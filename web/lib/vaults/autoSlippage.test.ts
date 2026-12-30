import { describe, expect, it } from 'vitest';

import {
  AUTO_FALLBACK_BPS,
  AUTO_MAX_BPS,
  AUTO_MIN_BPS,
  autoBand,
  perpReference,
  perpSlice,
  spotSlice,
  walkImpact,
} from './autoSlippage';

const e18 = 10n ** 18n;
const tenth = { burned: 1000n * e18, supply: 10_000n * e18 };

describe('perpSlice', () => {
  it('takes burned / supply of the position in whole size units, as the contract does', () => {
    // 1.23456 BTC, 5 size decimals: 10% is 0.123456, rounded down to 0.12345.
    expect(perpSlice({ size: 1.23456, szDecimals: 5, reference: 100_000, ...tenth })).toBe(0.12345);
    expect(perpSlice({ size: -1.23456, szDecimals: 5, reference: 100_000, ...tenth })).toBe(0.12345);
  });

  it('is nothing under the exchange minimum (the contract sends no order)', () => {
    // 10% of 0.0009 BTC at 100,000 is $9: skipped. At $11 it is sent.
    expect(perpSlice({ size: 0.0009, szDecimals: 5, reference: 100_000, ...tenth })).toBe(0);
    expect(perpSlice({ size: 0.0011, szDecimals: 5, reference: 100_000, ...tenth })).toBe(0.00011);
  });
});

describe('spotSlice', () => {
  it('takes burned / supply of the balance in whole lots', () => {
    // 1234.5678 HYPE (wei decimals 8, size decimals 2): 10% is 123.45678, in whole lots 123.45.
    expect(spotSlice({ total: 1234.5678, szDecimals: 2, weiDecimals: 8, reference: 30, ...tenth })).toBe(123.45);
    expect(spotSlice({ total: 2, szDecimals: 2, weiDecimals: 8, reference: 30, ...tenth })).toBe(0);
  });
});

describe('perpReference', () => {
  it('is the side of mark and oracle worse for the vault', () => {
    expect(perpReference(true, 100, 101)).toBe(101);
    expect(perpReference(false, 100, 101)).toBe(100);
  });
});

describe('walkImpact', () => {
  const bids = [
    { px: 100, sz: 1 },
    { px: 99, sz: 2 },
    { px: 97, sz: 5 },
  ];
  const asks = [
    { px: 101, sz: 1 },
    { px: 102, sz: 2 },
  ];

  it('measures a sale against the reference, not the mid: a book above the reference costs nothing', () => {
    expect(walkImpact({ side: 'sell', size: 0.5, reference: 100 }, bids)).toEqual({ ok: true, impact: 0 });
    expect(walkImpact({ side: 'sell', size: 1, reference: 101 }, bids)).toEqual({ ok: true, impact: 1 / 101 });
  });

  it('walks the levels the size takes and reads the worst fill', () => {
    // 2.5 takes 1 at 100, 1.5 at 99: worst 99, 1% under a reference of 100.
    expect(walkImpact({ side: 'sell', size: 2.5, reference: 100 }, bids)).toEqual({ ok: true, impact: 0.01 });
    // 3.5 reaches the 97 level.
    expect(walkImpact({ side: 'sell', size: 3.5, reference: 100 }, bids)).toEqual({ ok: true, impact: 0.03 });
  });

  it('mirrors for a buy (a short closed)', () => {
    expect(walkImpact({ side: 'buy', size: 2, reference: 100 }, asks)).toEqual({ ok: true, impact: 0.02 });
    expect(walkImpact({ side: 'buy', size: 1, reference: 102 }, asks)).toEqual({ ok: true, impact: 0 });
  });

  it('reports a book too shallow for the slice', () => {
    expect(walkImpact({ side: 'sell', size: 9, reference: 100 }, bids)).toEqual({ ok: false, reason: 'depth' });
    expect(walkImpact({ side: 'buy', size: 1, reference: 100 }, [])).toEqual({ ok: false, reason: 'depth' });
  });
});

describe('autoBand', () => {
  it('takes the worst market, times 1.5, plus the margin, rounded up to whole bps', () => {
    // 0.1% and 0.3%: 0.3% × 1.5 = 45 bps + 5 = 50 bps.
    expect(
      autoBand([
        { ok: true, impact: 0.001 },
        { ok: true, impact: 0.003 },
      ]),
    ).toEqual({ bps: 50, basis: 'books' });
    // 0.087%: 13.05 + 5 = 18.05 → 19 bps.
    expect(autoBand([{ ok: true, impact: 0.00087 }])).toEqual({ bps: 19, basis: 'books' });
  });

  it('never goes under the contract floor or over its ceiling', () => {
    expect(autoBand([{ ok: true, impact: 0 }])).toEqual({ bps: AUTO_MIN_BPS, basis: 'books' });
    expect(autoBand([{ ok: true, impact: 0.2 }])).toEqual({ bps: AUTO_MAX_BPS, basis: 'books' });
  });

  it('falls back to the conservative band when a book is unread or too shallow', () => {
    expect(autoBand([{ ok: true, impact: 0.001 }, null])).toEqual({ bps: AUTO_FALLBACK_BPS, basis: 'unread' });
    expect(
      autoBand([
        { ok: true, impact: 0.001 },
        { ok: false, reason: 'depth' },
      ]),
    ).toEqual({
      bps: AUTO_FALLBACK_BPS,
      basis: 'depth',
    });
  });

  it('is the narrowest band when there is nothing to close', () => {
    expect(autoBand([])).toEqual({ bps: AUTO_MIN_BPS, basis: 'none' });
  });
});
