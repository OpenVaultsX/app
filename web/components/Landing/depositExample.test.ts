import { describe, expect, it } from 'vitest';

import { depositExample } from './depositExample';

const base = {
  deposit: 10_000,
  platformEntryPct: 0.01,
  entryPct: 0.1,
  performancePct: 15,
  platformSharePct: 5,
  closePct: 0.2,
  returnPct: 20,
};

describe('depositExample', () => {
  it('charges the platform fee, then the entry fee on what is left', () => {
    const result = depositExample(base);
    expect(result.platformFee).toBeCloseTo(1, 6);
    expect(result.entryFee).toBeCloseTo(9.999, 6);
    expect(result.atEntry).toBeCloseTo(9_989.001, 6);
  });

  it('takes the performance fee only on the gain above the whole deposit', () => {
    const result = depositExample(base);
    const gain = 9_989.001 * 1.2 - 10_000;
    expect(result.performanceFee).toBeCloseTo(gain * 0.15, 6);
    expect(result.toPlatform).toBeCloseTo(gain * 0.15 * 0.05, 6);
    expect(result.toLeader + result.toPlatform).toBeCloseTo(result.performanceFee, 9);
  });

  it('charges no performance fee below the price paid', () => {
    expect(depositExample({ ...base, returnPct: 0.05 }).performanceFee).toBe(0);
    expect(depositExample({ ...base, returnPct: -10 }).performanceFee).toBe(0);
  });

  it('pays what is left after the close fee', () => {
    const result = depositExample({ ...base, returnPct: -10 });
    expect(result.closeFee).toBeCloseTo(result.grown * 0.002, 6);
    expect(result.received).toBeCloseTo(result.grown - result.closeFee, 6);
  });

  it('charges the close fee on every share paid, the performance fee’s included (1x positions)', () => {
    const result = depositExample(base);
    expect(result.closeFee).toBeCloseTo(result.grown * 0.002, 6);
    expect(result.received).toBeCloseTo(result.grown - result.performanceFee - result.closeFee, 6);
  });
});
