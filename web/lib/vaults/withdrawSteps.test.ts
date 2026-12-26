import { describe, expect, it } from 'vitest';

import {
  holdState,
  nextWithdrawStep,
  PENDING,
  roundCalls,
  SENDING,
  STEP_GAP_S,
  UNMEASURED,
  type WithdrawalProgress,
} from './withdrawSteps';

const usd = (v: number) => BigInt(Math.round(v * 1e6));
const T = 1_000_000;
const base: WithdrawalProgress = {
  id: 7n,
  paid: false,
  requestedAt: T,
  round: 1,
  roundAt: T,
  cumAssets: usd(500),
  roundSent: true,
  held: 0n,
  hold: 'none',
};
const step = (over: Partial<Parameters<typeof nextWithdrawStep>[0]>) =>
  nextWithdrawStep({
    withdrawal: base,
    now: T + 10,
    cash: 0n,
    cumPaid: 0n,
    lastSent: 0,
    retryDelay: 30,
    creditBlocks: 10,
    ...over,
  });

describe('nextWithdrawStep', () => {
  it('is done once paid and the round has gone out in full', () => {
    expect(step({ withdrawal: { ...base, paid: true } })).toEqual({ kind: 'done' });
  });

  it('keeps sending the closing round, a chunk per call, even after the payment', () => {
    const open = { ...base, roundSent: false };
    expect(step({ withdrawal: open })).toMatchObject({ kind: 'send', reason: 'close' });
    expect(step({ withdrawal: { ...open, paid: true } })).toMatchObject({ kind: 'send', reason: 'close' });
  });

  it('leaves a gap after the last call and the withdraw call itself', () => {
    const open = { ...base, roundSent: false };
    expect(step({ withdrawal: open, now: T + 1 })).toEqual({ kind: 'wait', reason: 'landing', until: T + STEP_GAP_S });
    expect(step({ withdrawal: open, lastSent: T + 8, now: T + 9 })).toMatchObject({ kind: 'wait' });
  });

  it('names each close call apart, so a resumed page sends the next chunk and not the same one twice', () => {
    const open = { ...base, roundSent: false };
    const first = step({ withdrawal: open });
    const second = step({ withdrawal: open, lastSent: T + 10, now: T + 20 });
    expect(first.kind === 'send' && second.kind === 'send' && first.key !== second.key).toBe(true);
  });

  it('pays when HyperEVM holds the USDC for it and every withdrawal before it', () => {
    expect(step({ cash: usd(300), cumPaid: usd(200) })).toMatchObject({ kind: 'send', reason: 'pay' });
    expect(step({ cash: usd(299), cumPaid: usd(200) }).kind).toBe('wait');
  });

  it('waits for the USDC, then asks again and closes what is missing after the retry delay', () => {
    expect(step({ now: T + 29 })).toEqual({ kind: 'wait', reason: 'retry', until: T + 30 });
    expect(step({ now: T + 30 })).toMatchObject({ kind: 'send', reason: 'retry' });
    // A withdrawal that closed nothing (round 0) only waits for its USDC to land.
    expect(step({ withdrawal: { ...base, round: 0, roundAt: 0 }, now: T + 5 })).toMatchObject({ reason: 'landing' });
  });

  it('counts the retry delay from the page’s last call', () => {
    expect(step({ lastSent: T + 40, now: T + 60 })).toEqual({ kind: 'wait', reason: 'retry', until: T + 70 });
  });
});

describe('closing cost', () => {
  it('reads the state from closeCost and measuring', () => {
    const at = (sentBlock: bigint, measuring = 0n, held = usd(20)) => holdState({ id: 7n, held, sentBlock, measuring });
    expect(at(PENDING, 0n, 0n)).toBe('none');
    expect(at(PENDING)).toBe('quiet');
    expect(at(PENDING, 8n)).toBe('quiet');
    expect(at(PENDING, 3n)).toBe('queued');
    expect(at(SENDING, 8n)).toBe('sending');
    expect(at(UNMEASURED)).toBe('unmeasured');
    expect(at(123n)).toBe('settling');
    expect(at(0n)).toBe('settling');
  });

  it('is not done while a hold waits to be settled, paid or not', () => {
    const settling = { ...base, paid: true, held: usd(20), hold: 'settling' as const };
    expect(step({ withdrawal: settling })).toMatchObject({ kind: 'send', reason: 'settle' });
    expect(step({ withdrawal: settling, now: T + 1 })).toMatchObject({ kind: 'wait', reason: 'landing' });
    expect(step({ withdrawal: { ...settling, held: 0n, hold: 'none' } })).toEqual({ kind: 'done' });
  });

  it('asks less often while the round waits for a quiet account', () => {
    const quiet = { ...base, roundSent: false, held: usd(20), hold: 'quiet' as const };
    expect(step({ withdrawal: quiet, now: T + 5 })).toEqual({ kind: 'wait', reason: 'quiet', until: T + 10 });
    expect(step({ withdrawal: quiet, now: T + 10 })).toMatchObject({ kind: 'send', reason: 'close' });
    const queued = { ...quiet, hold: 'queued' as const };
    expect(step({ withdrawal: queued, now: T + 5 })).toMatchObject({ kind: 'wait', reason: 'quiet' });
  });
});

describe('roundCalls', () => {
  it('splits the closes left into calls of CLOSES_PER_CALL', () => {
    expect(roundCalls({ assets: 20, sent: 8, perCall: 8 })).toEqual({ left: 12, calls: 2 });
    expect(roundCalls({ assets: 5, sent: 8, perCall: 8 })).toEqual({ left: 0, calls: 0 });
  });
});
