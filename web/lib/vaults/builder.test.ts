import { zeroAddress } from 'viem';
import { describe, expect, it } from 'vitest';

import { builderEligible, chooseBuilder, type BuilderInput } from './builder';

const platform = '0x00000000000000000000000000000000000000b1';
const referrer = '0x00000000000000000000000000000000000000b2';
const base: BuilderInput = {
  siteFee: 50,
  platform,
  platformMax: 50,
  referrer,
  referrerMax: 50,
  referrerEligible: true,
};

describe('chooseBuilder', () => {
  it('sends the referrer builder when it is approved and eligible', () => {
    expect(chooseBuilder(base)).toEqual({ builder: referrer, fee: 50, source: 'referrer' });
  });

  it('falls back to the platform builder when the referrer is not eligible, unknown or unreadable', () => {
    const fallback = { builder: platform, fee: 50, source: 'platform' };
    expect(chooseBuilder({ ...base, referrerEligible: false })).toEqual(fallback);
    expect(chooseBuilder({ ...base, referrerEligible: null })).toEqual(fallback);
    expect(chooseBuilder({ ...base, referrer: zeroAddress })).toEqual(fallback);
    expect(chooseBuilder({ ...base, referrerMax: 0 })).toEqual(fallback);
  });

  it('caps the site fee at what the vault approved for that builder', () => {
    expect(chooseBuilder({ ...base, referrerMax: 30 })?.fee).toBe(30);
    expect(chooseBuilder({ ...base, referrerEligible: false, platformMax: 20 })?.fee).toBe(20);
    expect(chooseBuilder({ ...base, siteFee: 10 })?.fee).toBe(10);
  });

  it('sends no builder when the site charges none or neither builder is approved', () => {
    expect(chooseBuilder({ ...base, siteFee: 0 })).toBeNull();
    expect(chooseBuilder({ ...base, referrerEligible: false, platform: zeroAddress })).toBeNull();
    expect(chooseBuilder({ ...base, referrer: zeroAddress, platformMax: 0 })).toBeNull();
  });
});

describe('builderEligible', () => {
  it('needs 100 USDC of perp account value', () => {
    expect(builderEligible(100)).toBe(true);
    expect(builderEligible(99.99)).toBe(false);
    expect(builderEligible(Number.NaN)).toBe(false);
  });
});
