import { describe, expect, it } from 'vitest';

import { nextSetupStep, readinessPending, setupSteps, signaturesLeft, tradeReady, type SetupFacts } from './setupSteps';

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
    expect(keys({ strict: true, created: false })).toEqual(['terms', 'approve', 'create', 'funded', 'start']);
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

  describe('a public vault’s draft', () => {
    it('lists the batches after the creation and the start before it exists', () => {
      expect(keys({ strict: true, created: false, batches: 2 })).toEqual([
        'terms',
        'approve',
        'create',
        'markets',
        'funded',
        'start',
      ]);
      expect(signaturesLeft(setupSteps({ strict: true, created: false, batches: 2 }))).toBe(5);
      // A list the creation holds: no batches, the start right after.
      expect(keys({ strict: true, created: false, batches: 0 })).not.toContain('markets');
    });

    it('waits for the start once the vault exists, and is done when it started', () => {
      const draft = setupSteps({ strict: true, created: true, funded: true, started: false });
      expect(nextSetupStep(draft)).toEqual({ key: 'start', done: false, wallet: true });
      expect(tradeReady(draft)).toBe(false);
      expect(nextSetupStep(setupSteps({ strict: true, created: true, funded: true, started: true }))).toBeNull();
    });

    it('has no start for a vault of a factory without drafts', () => {
      expect(keys({ strict: true, created: true, funded: true })).toEqual(['terms', 'approve', 'create', 'funded']);
    });

    it('waits for the draft read of a public vault', () => {
      const facts = {
        details: true,
        strict: true,
        activated: false,
        hasAgent: false,
        local: false,
        referralOn: false,
        leaderHere: false,
        settled: { account: true, localAgent: true, liveAgents: true, referral: true, bigBlocks: true },
      };
      expect(readinessPending({ ...facts, settled: { ...facts.settled, draft: false } })).toBe(true);
      expect(readinessPending({ ...facts, settled: { ...facts.settled, draft: true } })).toBe(false);
    });
  });

  describe('big blocks', () => {
    const long = { strict: true, created: false, termsSigned: true, approved: true, bigBlock: true };

    it('is not mentioned while the list fits a normal block', () => {
      expect(keys({ strict: true, created: false })).toEqual(['terms', 'approve', 'create', 'funded', 'start']);
      expect(keys({ strict: true, created: false, bigBlock: false, bigBlocksOn: false })).not.toContain('bigBlocks');
    });

    it('asks the wallet to switch to big blocks before the creation when the list needs them', () => {
      const steps = setupSteps({ ...long, bigBlocksOn: false });
      expect(steps.map((s) => s.key)).toEqual(['terms', 'approve', 'bigBlocks', 'create', 'funded', 'start']);
      expect(nextSetupStep(steps)).toEqual({ key: 'bigBlocks', done: false, wallet: true });
      expect(signaturesLeft(steps)).toBe(3);
      // Not read yet: still to do, so the create flow never sends a big creation into a normal block.
      expect(nextSetupStep(setupSteps(long))?.key).toBe('bigBlocks');
    });

    it('skips the switch when the wallet already uses big blocks', () => {
      const steps = setupSteps({ ...long, bigBlocksOn: true });
      expect(done({ ...long, bigBlocksOn: true })).toContain('bigBlocks');
      expect(nextSetupStep(steps)?.key).toBe('create');
    });

    it('after creation offers switching back as an optional last step while the wallet is on big blocks', () => {
      const made = setupSteps({ strict: true, created: true, funded: true, bigBlocksOn: true });
      expect(made.map((s) => s.key)).toEqual(['terms', 'approve', 'create', 'funded', 'bigBlocksOff']);
      expect(nextSetupStep(made)).toEqual({ key: 'bigBlocksOff', done: false, wallet: true, optional: true });
      expect(tradeReady(made)).toBe(true);
      // Also for an API-key vault, after everything else.
      const api = {
        strict: false,
        created: true,
        activated: true,
        hasAgent: true,
        keyLive: true,
        referral: 'notSet' as const,
      };
      expect(keys({ ...api, bigBlocksOn: true }).slice(-2)).toEqual(['referral', 'bigBlocksOff']);
      expect(keys({ ...api, bigBlocksOn: true, referral: undefined }).slice(-2)).toEqual(['key', 'bigBlocksOff']);
    });

    it('drops the switch back once the wallet is on normal blocks, unless this flow turned big blocks on', () => {
      expect(keys({ strict: true, created: true, funded: true, bigBlocksOn: false })).not.toContain('bigBlocksOff');
      expect(keys({ strict: true, created: true, funded: true })).not.toContain('bigBlocksOff');
      // The create flow right after a creation that needed big blocks: the switch back shows as done.
      const back = setupSteps({ strict: true, created: true, bigBlock: true, bigBlocksOn: false });
      expect(back.find((s) => s.key === 'bigBlocksOff')).toEqual({
        key: 'bigBlocksOff',
        done: true,
        wallet: true,
        optional: true,
      });
      // Before creation, big blocks on: only the switch on, done; no switch back yet.
      expect(keys({ ...long, bigBlocksOn: true })).not.toContain('bigBlocksOff');
    });
  });

  describe('readinessPending', () => {
    const all = { account: true, localAgent: true, liveAgents: true, referral: true, bigBlocks: true };
    const api = {
      details: true,
      strict: false,
      activated: true,
      hasAgent: true,
      local: false,
      referralOn: true,
      leaderHere: true,
      settled: all,
    };

    it('stays loading until every fact a step depends on has answered', () => {
      expect(readinessPending(api)).toBe(false);
      expect(readinessPending({ ...api, details: false })).toBe(true);
      expect(readinessPending({ ...api, settled: { ...all, liveAgents: false } })).toBe(true);
      expect(readinessPending({ ...api, settled: { ...all, referral: false } })).toBe(true);
      expect(readinessPending({ ...api, settled: { ...all, bigBlocks: false } })).toBe(true);
      // The seed's arrival is read from the account only while the vault is not activated.
      expect(readinessPending({ ...api, activated: false, settled: { ...all, account: false } })).toBe(true);
      expect(readinessPending({ ...api, settled: { ...all, account: false } })).toBe(false);
    });

    it('waits only for the facts the vault’s kind and the visitor need', () => {
      const none = { account: false, localAgent: false, liveAgents: false, referral: false, bigBlocks: false };
      // A public vault, activated, seen by a visitor: nothing to wait for.
      expect(readinessPending({ ...api, strict: true, leaderHere: false, settled: none })).toBe(false);
      // No key set yet: the key listing is not read; no referral code on the site: the referral is not read.
      expect(readinessPending({ ...api, hasAgent: false, referralOn: false, leaderHere: false, settled: none })).toBe(
        false,
      );
      // The devnet reads the key from LocalCore, not from Hyperliquid.
      expect(readinessPending({ ...api, local: true, settled: { ...all, liveAgents: false } })).toBe(false);
      expect(readinessPending({ ...api, local: true, settled: { ...all, localAgent: false } })).toBe(true);
    });
  });

  it('adds the referral code as an optional last step for API vaults (our first vault: not set, live)', () => {
    const live = { strict: false, created: true, funded: true, activated: true, hasAgent: true, keyLive: true };
    expect(keys({ ...live, referral: undefined })).not.toContain('referral');
    const missing = setupSteps({ ...live, referral: 'notSet' });
    expect(nextSetupStep(missing)?.key).toBe('referral');
    // Trading does not wait for it, and it asks no wallet signature.
    expect(tradeReady(missing)).toBe(true);
    expect(signaturesLeft(missing)).toBe(0);
    expect(nextSetupStep(setupSteps({ ...live, referral: 'set' }))).toBeNull();
    // Hyperliquid would not take the code for this vault (N/A): the step closes, said once, no nagging.
    const closed = setupSteps({ ...live, referral: 'notApplicable' }).find((s) => s.key === 'referral');
    expect(closed).toEqual({ key: 'referral', done: true, wallet: false, optional: true, closed: 'notApplicable' });
    expect(nextSetupStep(setupSteps({ ...live, referral: 'notApplicable' }))).toBeNull();
    // Before the key is live nothing is known about the code's fate: the step waits, not closed.
    expect(
      setupSteps({ ...live, keyLive: false, referral: 'notApplicable' }).find((s) => s.key === 'referral')?.closed,
    ).toBeUndefined();
    expect(keys({ strict: true, created: true, referral: 'notSet' })).not.toContain('referral');
    expect(tradeReady(setupSteps({ ...live, keyLive: false, referral: 'notSet' }))).toBe(false);
  });
});
