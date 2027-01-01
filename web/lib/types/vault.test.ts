import { describe, expect, it } from 'vitest';

import { createVaultSchema, toVaultParams, TradingMode } from './vault';

const base = {
  name: 'Alpha',
  symbol: 'hvALPHA',
  mode: TradingMode.Agent,
  seedUsdc: 1000,
  performanceFeePct: 20,
  entryFeePct: 0.1,
  closeFeePct: 0,
  minLeaderSharePct: 5,
  maxDrawdownPct: 20,
  priceBandPct: 0,
  maxOrderNotionalPct: 0,
  lockupHours: 24,
  liquidityBufferPct: 5,
  markets: [0, 159],
  initialAgent: '',
  gasHype: 0.1,
  maxExposureX: 3,
  referralCode: '',
};

describe('createVaultSchema', () => {
  it('accepts an agent-mode vault without strict settings', () => {
    expect(createVaultSchema.safeParse(base).success).toBe(true);
  });

  it('requires markets and limits in strict mode', () => {
    const result = createVaultSchema.safeParse({ ...base, mode: TradingMode.Strict, markets: [] });
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.path[0])).toEqual([
      'markets',
      'priceBandPct',
      'maxOrderNotionalPct',
    ]);
  });

  it('keeps the factory bounds: leader share cap, order cap reaching 10 USD', () => {
    expect(createVaultSchema.safeParse({ ...base, minLeaderSharePct: 91 }).success).toBe(false);
    expect(createVaultSchema.safeParse({ ...base, minLeaderSharePct: 90 }).success).toBe(true);
    const strict = { ...base, mode: TradingMode.Strict, priceBandPct: 1 };
    expect(createVaultSchema.safeParse({ ...strict, maxOrderNotionalPct: 9 }).success).toBe(false);
    expect(createVaultSchema.safeParse({ ...strict, maxOrderNotionalPct: 10 }).success).toBe(true);
    expect(createVaultSchema.safeParse({ ...strict, maxOrderNotionalPct: 101 }).success).toBe(false);
  });

  it('rejects a seed below the factory minimum and fees above the caps', () => {
    expect(createVaultSchema.safeParse({ ...base, seedUsdc: 50 }).success).toBe(false);
    expect(createVaultSchema.safeParse({ ...base, entryFeePct: 2 }).success).toBe(false);
  });
});

it('accepts any number of markets in strict mode and an exposure cap from 1x to 50x', () => {
  const strict = { ...base, mode: TradingMode.Strict, priceBandPct: 1, maxOrderNotionalPct: 50 };
  const many = Array.from({ length: 120 }, (_, i) => i);
  expect(createVaultSchema.safeParse({ ...strict, markets: many }).success).toBe(true);
  expect(createVaultSchema.safeParse({ ...strict, maxExposureX: 50 }).success).toBe(true);
  expect(createVaultSchema.safeParse({ ...strict, maxExposureX: 0.5 }).success).toBe(false);
  expect(createVaultSchema.safeParse({ ...strict, maxExposureX: 51 }).success).toBe(false);
});

describe('toVaultParams', () => {
  it('converts percents to basis points', () => {
    const params = toVaultParams(createVaultSchema.parse(base));
    expect(params.performanceFeeBps).toBe(2000);
    expect(params.entryFeeBps).toBe(10);
    expect(params.minLeaderShareBps).toBe(500);
    expect(params.initialAgent).toBe('0x0000000000000000000000000000000000000000');
    expect(params.markets).toEqual([]); // agent vaults send no market list
    expect(params.lockupSeconds).toBe(86_400);
    expect(params.liquidityBufferBps).toBe(500);
  });

  it('sends the platform fee on withdrawals the leader chose, 0 by default, at most the contract cap', () => {
    expect(toVaultParams(createVaultSchema.parse({ ...base, closeFeePct: 0 })).closeFeeBps).toBe(0);
    expect(toVaultParams(createVaultSchema.parse({ ...base, closeFeePct: 0.25 })).closeFeeBps).toBe(25);
    expect(createVaultSchema.safeParse({ ...base, closeFeePct: 1.01 }).success).toBe(false);
  });

  it('rejects a lock-up or buffer past the factory caps', () => {
    expect(createVaultSchema.safeParse({ ...base, lockupHours: 24 * 8 }).success).toBe(false);
    expect(createVaultSchema.safeParse({ ...base, liquidityBufferPct: 21 }).success).toBe(false);
  });
});

describe('referral code', () => {
  it('takes a lower-case code of 3 to 32 letters, digits and dashes, or nothing', () => {
    expect(createVaultSchema.safeParse({ ...base, referralCode: 'my-code-1' }).success).toBe(true);
    expect(createVaultSchema.safeParse({ ...base, referralCode: '' }).success).toBe(true);
    expect(createVaultSchema.safeParse({ ...base, referralCode: 'MyCode' }).success).toBe(false);
    expect(createVaultSchema.safeParse({ ...base, referralCode: 'ab' }).success).toBe(false);
  });
});
