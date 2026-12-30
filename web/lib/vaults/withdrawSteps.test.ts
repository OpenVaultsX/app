import { describe, expect, it } from 'vitest';

import {
  ASK_AGAIN_S,
  nextWithdrawStep,
  resolutionOf,
  roundCalls,
  STEP_GAP_S,
  widerBand,
  type WithdrawalProgress,
} from './withdrawSteps';

const usd = (v: number) => BigInt(Math.round(v * 1e6));
const T = 1_000_000;
const B = 5_000n;
const base: WithdrawalProgress = {
  id: 7n,
  paid: false,
  resolved: false,
  requestedAt: T,
  cumAssets: usd(500),
  closes: true,
  sentBlock: B,
};
const step = (over: Partial<Parameters<typeof nextWithdrawStep>[0]>) =>
  nextWithdrawStep({
    withdrawal: base,
    now: T + 10,
    block: B + 20n,
    cash: 0n,
    cumPaid: 0n,
    lastSent: 0,
    creditBlocks: 10,
    ...over,
  });

describe('nextWithdrawStep', () => {
  it('is done once paid, whether the closes filled or the shares came back', () => {
    expect(step({ withdrawal: { ...base, paid: true, resolved: true } })).toEqual({ kind: 'done' });
  });

  it('sends the closing round a chunk per call until it is out', () => {
    const open = { ...base, sentBlock: 0n };
    expect(step({ withdrawal: open })).toMatchObject({ kind: 'send', reason: 'close' });
  });

  it('leaves a gap after the last call and the withdraw call itself', () => {
    const open = { ...base, sentBlock: 0n };
    expect(step({ withdrawal: open, now: T + 1 })).toEqual({ kind: 'wait', reason: 'landing', until: T + STEP_GAP_S });
    expect(step({ withdrawal: open, lastSent: T + 8, now: T + 9 })).toMatchObject({ kind: 'wait' });
  });

  it('names each close call apart, so a resumed page sends the next chunk and not the same one twice', () => {
    const open = { ...base, sentBlock: 0n };
    const first = step({ withdrawal: open });
    const second = step({ withdrawal: open, lastSent: T + 10, now: T + 20 });
    expect(first.kind === 'send' && second.kind === 'send' && first.key !== second.key).toBe(true);
  });

  it('waits the credit window after the closes went out, then resolves', () => {
    // Sent at block 5000 with a window of 10 blocks: readable from block 5011.
    expect(step({ block: B + 5n })).toEqual({ kind: 'wait', reason: 'credit', until: T + 10 + 6 });
    expect(step({ block: B + 10n })).toMatchObject({ kind: 'wait', reason: 'credit' });
    expect(step({ block: B + 11n })).toMatchObject({ kind: 'send', reason: 'resolve' });
    // Never under the gap after the last call.
    expect(step({ block: B + 5n, now: T + 1 })).toEqual({ kind: 'wait', reason: 'credit', until: T + 1 + 6 });
    expect(step({ block: B + 11n, now: T + 1 })).toMatchObject({ kind: 'wait', reason: 'landing' });
  });

  it('pays once resolved when HyperEVM holds the USDC for it and every withdrawal before it', () => {
    const resolved = { ...base, resolved: true };
    expect(step({ withdrawal: resolved, cash: usd(300), cumPaid: usd(200) })).toMatchObject({
      kind: 'send',
      reason: 'pay',
    });
    expect(step({ withdrawal: resolved, cash: usd(299), cumPaid: usd(200) }).kind).toBe('wait');
  });

  it('gives the USDC asked from Hyperliquid time to land, then asks again', () => {
    const resolved = { ...base, resolved: true };
    expect(step({ withdrawal: resolved, now: T + ASK_AGAIN_S - 1 })).toEqual({
      kind: 'wait',
      reason: 'landing',
      until: T + ASK_AGAIN_S,
    });
    expect(step({ withdrawal: resolved, now: T + ASK_AGAIN_S })).toMatchObject({ kind: 'send', reason: 'ask' });
    // Counted from the page's last call.
    expect(step({ withdrawal: resolved, lastSent: T + 40, now: T + 50 })).toEqual({
      kind: 'wait',
      reason: 'landing',
      until: T + 40 + ASK_AGAIN_S,
    });
  });
});

describe('resolutionOf', () => {
  it('reads the outcome from the record and the event', () => {
    expect(resolutionOf({ resolved: false, assets: usd(1) }, undefined)).toBeNull();
    expect(resolutionOf({ resolved: true, assets: 0n }, 0)).toBe('cancelled');
    expect(resolutionOf({ resolved: true, assets: usd(1) }, 4_000)).toBe('partial');
    expect(resolutionOf({ resolved: true, assets: usd(1) }, 10_000)).toBe('filled');
    expect(resolutionOf({ resolved: true, assets: usd(1) }, undefined)).toBe('filled');
  });
});

describe('widerBand', () => {
  it('doubles the band up to the widest the contract takes', () => {
    expect(widerBand(50, 500)).toBe(100);
    expect(widerBand(300, 500)).toBe(500);
    expect(widerBand(500, 500)).toBeNull();
  });
});

describe('roundCalls', () => {
  it('splits the closes left into calls of CLOSES_PER_CALL', () => {
    expect(roundCalls({ assets: 20, sent: 8, perCall: 8 })).toEqual({ left: 12, calls: 2 });
    expect(roundCalls({ assets: 5, sent: 8, perCall: 8 })).toEqual({ left: 0, calls: 0 });
  });
});
