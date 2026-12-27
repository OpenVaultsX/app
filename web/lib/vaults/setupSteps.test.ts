import { describe, expect, it } from 'vitest';

import { nextSetupStep, setupSteps, signaturesLeft, tradeReady, type SetupFacts } from './setupSteps';

const keys = (facts: SetupFacts) => setupSteps(facts).map((s) => s.key);
const done = (facts: SetupFacts) =>
  setupSteps(facts)
    .filter((s) => s.done)
    .map((s) => s.key);

describe('setupSteps', () => {
  it('lists activation and the API key only for API-key vaults', () => {
    expect(keys({ strict: false, created: false })).toEqual([
      'terms',
      'approve',
      'create',
      'funded',
      'activate',
      'key',
    ]);
    expect(keys({ strict: true, created: false })).toEqual(['terms', 'approve', 'create', 'funded']);
  });

  it('before the vault exists, follows the create flow', () => {
    const fresh = setupSteps({ strict: false, created: false });
    expect(nextSetupStep(fresh)?.key).toBe('terms');
    expect(signaturesLeft(fresh)).toBe(4);
    expect(nextSetupStep(setupSteps({ strict: false, created: false, termsSigned: true }))?.key).toBe('approve');
    // An allowance that already covers the seed skips the approval.
    expect(nextSetupStep(setupSteps({ strict: false, created: false, approved: true }))?.key).toBe('terms');
    expect(nextSetupStep(setupSteps({ strict: true, created: false, termsSigned: true, approved: true }))?.key).toBe(
      'create',
    );
  });

  it('ignores chain facts about a vault that does not exist yet', () => {
    expect(done({ strict: false, created: false, funded: true, activated: true, keyLive: true })).toEqual([]);
  });

  it('after creation: Terms, approval and creation are done, the seed is the next wait', () => {
    const steps = setupSteps({ strict: false, created: true, hasAgent: true });
    expect(done({ strict: false, created: true, hasAgent: true })).toEqual(['terms', 'approve', 'create']);
    expect(nextSetupStep(steps)).toEqual({ key: 'funded', done: false, wallet: false });
    expect(signaturesLeft(steps)).toBe(1);
  });

  it('asks for the activation once the seed arrived', () => {
    const next = nextSetupStep(setupSteps({ strict: false, created: true, funded: true, hasAgent: true }));
    expect(next).toEqual({ key: 'activate', done: false, wallet: true });
  });

  it('waits for the API key after activation, or asks for one when the vault has none', () => {
    expect(nextSetupStep(setupSteps({ strict: false, created: true, activated: true, hasAgent: true }))).toEqual({
      key: 'key',
      done: false,
      wallet: false,
    });
    expect(nextSetupStep(setupSteps({ strict: false, created: true, activated: true, hasAgent: false }))).toEqual({
      key: 'key',
      done: false,
      wallet: true,
    });
  });

  it('an activated vault counts as funded even with an empty account', () => {
    expect(done({ strict: false, created: true, activated: true, funded: false })).toContain('funded');
  });

  it('is complete for an activated API vault with a live key, and for a funded public vault', () => {
    expect(
      nextSetupStep(setupSteps({ strict: false, created: true, activated: true, hasAgent: true, keyLive: true })),
    ).toBeNull();
    expect(nextSetupStep(setupSteps({ strict: true, created: true, funded: true }))).toBeNull();
    expect(signaturesLeft(setupSteps({ strict: true, created: true, funded: true }))).toBe(0);
  });

  it('adds the referral code as an optional last step for API vaults (our first vault: not set, live)', () => {
    const live = { strict: false, created: true, funded: true, activated: true, hasAgent: true, keyLive: true };
    expect(keys({ ...live, referral: undefined })).not.toContain('referral');
    const missing = setupSteps({ ...live, referral: false });
    expect(nextSetupStep(missing)?.key).toBe('referral');
    // Trading does not wait for it, and it asks no wallet signature.
    expect(tradeReady(missing)).toBe(true);
    expect(signaturesLeft(missing)).toBe(0);
    expect(nextSetupStep(setupSteps({ ...live, referral: true }))).toBeNull();
    expect(keys({ strict: true, created: true, referral: false })).not.toContain('referral');
    expect(tradeReady(setupSteps({ ...live, keyLive: false, referral: false }))).toBe(false);
  });
});
