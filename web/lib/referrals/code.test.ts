import { describe, expect, it } from 'vitest';

import { codeFromKey, isReferralCode, normalizeReferralCode, referralKey, referralLink, ZERO_KEY } from './code';

describe('referral codes', () => {
  it('accepts 3 to 32 characters of a-z, 0-9 and dashes, lower case', () => {
    expect(isReferralCode('abc')).toBe(true);
    expect(isReferralCode('my-code-2026')).toBe(true);
    expect(isReferralCode('a'.repeat(32))).toBe(true);
    expect(isReferralCode('ab')).toBe(false);
    expect(isReferralCode('a'.repeat(33))).toBe(false);
    expect(isReferralCode('Upper')).toBe(false);
    expect(isReferralCode('under_score')).toBe(false);
    expect(isReferralCode('')).toBe(false);
  });

  it('normalizes what a visitor typed or a link carried', () => {
    expect(normalizeReferralCode('  My-Code ')).toBe('my-code');
  });

  it('keys a code as the router does (ASCII, left-aligned, zero-padded) and reads it back', () => {
    const key = referralKey('abc');
    expect(key).toBe(`0x616263${'0'.repeat(58)}`);
    expect(codeFromKey(key)).toBe('abc');
    expect(referralKey('')).toBe(ZERO_KEY);
    expect(referralKey('Bad Code')).toBe(ZERO_KEY);
  });

  it('builds the link to share', () => {
    expect(referralLink('abc')).toMatch(/\/app\?ref=abc$/);
  });
});
