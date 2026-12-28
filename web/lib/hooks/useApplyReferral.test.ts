import { describe, expect, it } from 'vitest';

import type { SetupStep } from '@/lib/vaults/setupSteps';

import { shouldApplyReferral } from './useApplyReferral';

const step = (key: SetupStep['key'], done: boolean, over: Partial<SetupStep> = {}): SetupStep => ({
  key,
  done,
  wallet: false,
  ...over,
});
const live = [step('key', true), step('referral', false, { optional: true })];
const base = { isLeader: true, keyHere: true, steps: live, tried: false };

describe('shouldApplyReferral', () => {
  it('sends the code once the key is live, before any trade, from the leader’s browser that holds the key', () => {
    expect(shouldApplyReferral(base)).toBe(true);
  });

  it('never sends without the leader, the key here, a live key, or after this visit’s attempt', () => {
    expect(shouldApplyReferral({ ...base, isLeader: false })).toBe(false);
    expect(shouldApplyReferral({ ...base, keyHere: false })).toBe(false);
    expect(shouldApplyReferral({ ...base, steps: [step('key', false), step('referral', false)] })).toBe(false);
    expect(shouldApplyReferral({ ...base, tried: true })).toBe(false);
  });

  it('never retries once the account has a record: set, or N/A (closed as not applicable)', () => {
    expect(shouldApplyReferral({ ...base, steps: [step('key', true), step('referral', true)] })).toBe(false);
    expect(
      shouldApplyReferral({ ...base, steps: [step('key', true), step('referral', true, { closed: 'notApplicable' })] }),
    ).toBe(false);
    // A public vault has no referral step (no API key) and nothing to send.
    expect(shouldApplyReferral({ ...base, steps: [step('funded', true)] })).toBe(false);
  });
});
