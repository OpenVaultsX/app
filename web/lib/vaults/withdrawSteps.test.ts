import { describe, expect, it } from 'vitest';

import { ASK_AGAIN_S, nextWithdrawStep, roundCalls, STEP_GAP_S, type WithdrawalProgress } from './withdrawSteps';

const usd = (v: number) => BigInt(Math.round(v * 1e6));
const T = 1_000_000;
const B = 5_000n;
const base: WithdrawalProgress = { id: 7n, paid: false, requestedAt: T, needThrough: usd(500) };
const step = (over: Partial<Parameters<typeof nextWithdrawStep>[0]>) =>
  nextWithdrawStep({
    withdrawal: base,
    now: T + 10,
    block: B + 20n,
    cash: 0n,
    lastSent: 0,
    creditBlocks: 10,
    lastRoundBlock: B,
    roundOpen: false,
    ...over,
  });

describe('nextWithdrawStep', () => {
  it('is done once paid', () => {
    expect(step({ withdrawal: { ...base, paid: true } })).toEqual({ kind: 'done' });
  });

  it('pays when HyperEVM holds the USDC for it and every withdrawal before it', () => {
    expect(step({ cash: usd(300), withdrawal: { ...base, needThrough: usd(300) } })).toMatchObject({
      kind: 'send',
      reason: 'pay',
    });
    expect(step({ cash: usd(299), withdrawal: { ...base, needThrough: usd(300) } }).kind).not.toBe('done');
  });

  it('leaves a gap after the last call and the withdraw call itself', () => {
    expect(step({ cash: usd(500), now: T + 1 })).toEqual({ kind: 'wait', reason: 'landing', until: T + STEP_GAP_S });
    expect(step({ cash: usd(500), lastSent: T + 8, now: T + 9 })).toMatchObject({ kind: 'wait' });
  });

  it('goes on with a round partly out, each call named apart', () => {
    const first = step({ roundOpen: true });
    const second = step({ roundOpen: true, lastSent: T + 10, now: T + 20 });
    expect(first).toMatchObject({ kind: 'send', reason: 'process' });
    expect(first.kind === 'send' && second.kind === 'send' && first.key !== second.key).toBe(true);
  });

  it('waits the credit window after a round went out, then processes again', () => {
    // The last round at block 5000 with a window of 10 blocks: the next from block 5011.
    expect(step({ block: B + 5n, now: T + 100 })).toEqual({ kind: 'wait', reason: 'credit', until: T + 100 + 6 });
    expect(step({ block: B + 10n, now: T + 100 })).toMatchObject({ kind: 'wait', reason: 'credit' });
    expect(step({ block: B + 11n, now: T + 100 })).toMatchObject({ kind: 'send', reason: 'process' });
    // Never under the gap after the last call.
    expect(step({ block: B + 5n, now: T + 1 })).toEqual({ kind: 'wait', reason: 'credit', until: T + 1 + 6 });
  });

  it('gives the USDC asked from Hyperliquid time to land, then processes again', () => {
    expect(step({ now: T + ASK_AGAIN_S - 1 })).toEqual({ kind: 'wait', reason: 'landing', until: T + ASK_AGAIN_S });
    expect(step({ now: T + ASK_AGAIN_S })).toMatchObject({ kind: 'send', reason: 'process' });
    // Counted from the page's last call.
    expect(step({ lastSent: T + 40, now: T + 50 })).toEqual({
      kind: 'wait',
      reason: 'landing',
      until: T + 40 + ASK_AGAIN_S,
    });
  });
});

describe('roundCalls', () => {
  it('splits the closes left into calls of CLOSES_PER_CALL', () => {
    expect(roundCalls({ assets: 20, sent: 8, perCall: 8 })).toEqual({ left: 12, calls: 2 });
    expect(roundCalls({ assets: 5, sent: 8, perCall: 8 })).toEqual({ left: 0, calls: 0 });
  });
});
