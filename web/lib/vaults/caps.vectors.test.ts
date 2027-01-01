import { describe, expect, it } from 'vitest';

import vectors from '../../../contracts/vectors/vault-caps.json';

import { depositCap, leaderWithdrawCap } from './math';

/**
 * The leader's minimum share with shares in the withdrawal queue, as the contract enforces it on the simulator
 * (contracts/test/vectors/CapVectors.t.sol writes contracts/vectors/vault-caps.json): the most the leader's `withdraw`
 * takes and the most USDC someone else's `deposit` takes, each found by trying the call. The site's caps must be the
 * contract's: the leader's to the share; the deposit's never over it and at most a few units of USDC under it (the
 * cap solves the fees' floors in one step).
 */

type Case = { in: Record<string, string>; out: Record<string, string> };

const cases = vectors as Case[];

describe('cap vectors', () => {
  it('has queued shares in some cases, the leader’s among them', () => {
    expect(cases.some((c) => BigInt(c.in.lockedShares) > 0n)).toBe(true);
    expect(cases.some((c) => BigInt(c.in.leaderLocked) > 0n)).toBe(true);
  });

  it.each(cases.map((c, i) => [i, c] as const))('case %i: the caps are the contract’s', (_, c) => {
    const leader = leaderWithdrawCap({
      leaderShares: BigInt(c.in.leaderShares),
      supply: BigInt(c.in.supply),
      minShareBps: Number(c.in.minShareBps),
      stopped: false,
      leaderLocked: BigInt(c.in.leaderLocked),
      lockedShares: BigInt(c.in.lockedShares),
    });
    expect(leader).toBe(BigInt(c.out.leaderWithdrawMax));

    const deposit = depositCap({
      leaderShares: BigInt(c.in.leaderShares),
      supply: BigInt(c.in.supply),
      minShareBps: Number(c.in.minShareBps),
      price: BigInt(c.in.price),
      entryFeeBps: Number(c.in.entryFeeBps),
      platformEntryFeePpm: Number(c.in.platformEntryFeePpm),
      isLeader: false,
      leaderLocked: BigInt(c.in.leaderLocked),
      lockedShares: BigInt(c.in.lockedShares),
    });
    const max = BigInt(c.out.depositMax);
    expect(deposit).not.toBeNull();
    expect(deposit!).toBeLessThanOrEqual(max);
    expect(max - deposit!).toBeLessThan(100n);
  });
});
