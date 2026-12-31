import { describe, expect, it } from 'vitest';

import {
  depositCap,
  depositQuote,
  emergencyBandBps,
  leaderWithdrawCap,
  pastDrawdownLimit,
  payment,
  withdrawQuote,
} from './math';

const e18 = 10n ** 18n;
const usd = (v: number) => BigInt(Math.round(v * 1e6));
const base = {
  shares: 1000n * e18,
  price: e18,
  entryPrice: e18,
  isLeader: false,
  performanceFeeBps: 2000,
  closeFeeBps: 5,
  supply: 10_000n * e18,
  notional: 0n,
};

describe('withdrawQuote', () => {
  it('pays shares × price when the vault holds nothing to close', () => {
    const q = withdrawQuote(base);
    expect(q.assets).toBe(usd(1000));
    expect(q.closeFee).toBe(0n);
    expect(q.performanceFee).toBe(0n);
  });

  it('takes 20% of the withdrawer’s own gain above their entry price, in shares moved to the leader', () => {
    // Price 1.10 over an entry of 1.00: $100 gain on 1000 shares, $20 fee, $1080 paid.
    const q = withdrawQuote({ ...base, price: (110n * e18) / 100n });
    expect(q.performanceFee).toBe(usd(20) - 1n); // the fee shares round down
    expect(q.assets).toBe(usd(1080));
  });

  it('no performance fee at or below the entry price, and none for the leader', () => {
    expect(withdrawQuote({ ...base, price: (95n * e18) / 100n }).performanceFee).toBe(0n);
    const late = withdrawQuote({ ...base, price: (110n * e18) / 100n, entryPrice: (110n * e18) / 100n });
    expect(late.performanceFee).toBe(0n);
    const leader = withdrawQuote({ ...base, price: (110n * e18) / 100n, isLeader: true });
    expect(leader.performanceFee).toBe(0n);
    expect(leader.assets).toBe(usd(1100));
  });

  it('takes the platform’s close fee on the shares’ part of the positions, off the payout', () => {
    // 1000 of 10000 shares → 10% of $20,000 = $2,000 of positions: 0.05% of it is $1.
    const q = withdrawQuote({ ...base, notional: usd(20_000) });
    expect(q.closeFee).toBe(usd(1));
    expect(q.assets).toBe(usd(999));
  });

  it('sizes the fee on the shares, the performance fee’s included, and takes it off the payout after it', () => {
    // Price 1.25: a $250 gain on 1000 shares, $50 fee = 40 shares; 960 shares paid $1,200, less $1 on the slice.
    const q = withdrawQuote({ ...base, price: (125n * e18) / 100n, notional: usd(20_000) });
    expect(q.feeShares).toBe(40n * e18);
    expect(q.gross).toBe(usd(1200));
    expect(q.closeFee).toBe(usd(1));
    expect(q.assets).toBe(usd(1199));
  });

  it('never charges more than the payout', () => {
    const q = withdrawQuote({ ...base, notional: usd(10_000_000_000) });
    expect(q.closeFee).toBe(q.gross);
    expect(q.assets).toBe(0n);
  });

  it('charges nothing with a close fee of 0', () => {
    expect(withdrawQuote({ ...base, notional: usd(20_000), closeFeeBps: 0 }).closeFee).toBe(0n);
  });
});

describe('leaderWithdrawCap', () => {
  const cap = (leaderShares: bigint, supply: bigint, minShareBps: number, stopped = false) =>
    leaderWithdrawCap({ leaderShares, supply, minShareBps, stopped });

  it('keeps the leader at the minimum share of the shares left after the burn', () => {
    // Leader 60 of 100 shares, 10%: (60 − s) ≥ 0.1·(100 − s) ⇒ s ≤ 55.55…
    expect(cap(60n * e18, 100n * e18, 1000)).toBe(55555555555555555555n);
  });

  it('is everything when the vault is stopped or there is no minimum', () => {
    expect(cap(10n, 100n, 500, true)).toBeNull();
    expect(cap(10n, 100n, 0)).toBeNull();
  });

  it('is zero when the leader is already at or under the minimum', () => {
    expect(cap(5n * e18, 100n * e18, 500)).toBe(0n);
  });
});

describe('depositCap', () => {
  const base = {
    supply: 2_870n * 10n ** 15n,
    minShareBps: 500,
    price: e18,
    entryFeeBps: 0,
    platformEntryFeePpm: 0,
    isLeader: false,
  };

  it('is zero when the leader is at the minimum already (YAKIB: 0.1435 of 2.87 shares, 5%)', () => {
    expect(depositCap({ ...base, leaderShares: 1435n * 10n ** 14n })).toBe(0n);
  });

  it('allows what keeps the leader at the minimum', () => {
    // Leader 10 of 100 shares at 5%: up to 100 more shares → $100 at price 1.
    expect(depositCap({ ...base, leaderShares: 10n * e18, supply: 100n * e18 })).toBe(usd(100));
  });

  it('has no limit for the leader or without a minimum', () => {
    expect(depositCap({ ...base, leaderShares: 0n, isLeader: true })).toBeNull();
    expect(depositCap({ ...base, leaderShares: 0n, minShareBps: 0 })).toBeNull();
  });
});

describe('rules shared with the contract', () => {
  it('the deposit cap counts both fees: the contract checks the shares the deposit mints', () => {
    // Leader 10 of 100 shares at 5%: 100 more shares at price 1. With 1% platform and 1% entry fee the deposit is
    // priced with its own entry fee in the vault: 103.07 USDC mints exactly 100 shares.
    const cap = depositCap({
      leaderShares: 10n * e18,
      supply: 100n * e18,
      minShareBps: 500,
      price: e18,
      entryFeeBps: 100,
      platformEntryFeePpm: 10_000,
      isLeader: false,
    });
    expect(cap).toBe(103071531n);
    expect(
      depositQuote({ assets: cap!, price: e18, supply: 100n * e18, entryFeeBps: 100, platformEntryFeePpm: 10_000 })
        .shares,
    ).toBe(100n * e18);
  });

  it('takes the platform fee first, then the entry fee on the rest, and prices the shares with the entry fee in', () => {
    // 1000 USDC into 10,000 shares worth 10,000: 990 after the platform fee, 980.1 after the entry fee, which stays
    // in the vault, so the shares cost 10,009.9 / 10,000 each: 979.13 shares.
    const q = depositQuote({
      assets: usd(1000),
      price: e18,
      supply: 10_000n * e18,
      entryFeeBps: 100,
      platformEntryFeePpm: 10_000,
    });
    expect(q.platformFee).toBe(usd(10));
    expect(q.entryFee).toBe(usd(9.9));
    expect(q.shares).toBe(979130660645960499105n);
    // Without an entry fee the shares are the deposit at the price.
    const plain = depositQuote({
      assets: usd(1000),
      price: e18,
      supply: 10_000n * e18,
      entryFeeBps: 0,
      platformEntryFeePpm: 0,
    });
    expect(plain.shares).toBe(1000n * e18);
  });

  it('is past the drawdown limit from the checkpoint, or at twice the limit from the peak', () => {
    const at = (price: bigint) =>
      pastDrawdownLimit({ price, checkpointPrice: 80n * 10n ** 16n, peakPrice: e18, maxDrawdownBps: 1500 });
    // Checkpoint 0.80 after a fall from the 1.00 peak, limit 15%: past at 0.68 from the checkpoint; 30% from the peak
    // is 0.70, so 0.69 is already past.
    expect(at(71n * 10n ** 16n)).toBe(false);
    expect(at(69n * 10n ** 16n)).toBe(true);
  });

  it('is never past the limit when the stop is off (100%)', () => {
    expect(pastDrawdownLimit({ price: 1n, checkpointPrice: e18, peakPrice: e18, maxDrawdownBps: 10_000 })).toBe(false);
  });

  it('widens the emergency band by the hour up to the cap', () => {
    expect(emergencyBandBps(0)).toBe(50);
    expect(emergencyBandBps(3600 * 2)).toBe(150);
    expect(emergencyBandBps(3600 * 100)).toBe(500);
  });
});

describe('payment', () => {
  const base = {
    unpaid: 1000n * e18,
    cash: usd(10_000),
    pOut: e18,
    entryPrice: e18,
    exempt: false,
    performanceFeeBps: 0n,
    closeFeeBps: 10n,
    takerFeeBps: 4n,
    notional: usd(20_000),
    supply: 10_000n * e18,
    locked: 4000n * e18,
    roundOut: false,
  };

  it('takes the close fee and, once a round went out for the request, the round fee for the stayers', () => {
    // 10% of $20,000: $2 close fee at 10 bps; the round fee is 4 bps of it ($0.80) times the stayers' 60%: $0.48.
    expect(payment(base)).toMatchObject({ shares: 1000n * e18, closeFee: usd(2), roundFee: 0n, assets: usd(998) });
    expect(payment({ ...base, roundOut: true })).toMatchObject({ roundFee: usd(0.48), assets: usd(997.52) });
  });

  it('pays the part the cash covers, and nothing when the cash covers no share', () => {
    expect(payment({ ...base, cash: usd(100) }).shares).toBe(100n * e18);
    expect(payment({ ...base, cash: 0n })).toMatchObject({ shares: 0n, assets: 0n });
  });

  it('pays nothing for a part whose fees take all of it (the record waits)', () => {
    expect(payment({ ...base, cash: 1n, notional: usd(1_000_000_000) })).toMatchObject({ shares: 0n, assets: 0n });
  });
});

describe('caps with shares in the withdrawal queue', () => {
  it('the leader keeps the minimum of the shares outside the queue', () => {
    // Leader 60 of 100 shares, 10 of the leader's and 30 in all queued: (50 − s) ≥ 0.1·(70 − s) ⇒ s ≤ 47.77…
    const cap = leaderWithdrawCap({
      leaderShares: 60n * e18,
      supply: 100n * e18,
      minShareBps: 1000,
      stopped: false,
      leaderLocked: 10n * e18,
      lockedShares: 30n * e18,
    });
    expect(cap).toBe(47777777777777777777n);
  });

  it('a deposit may bring the shares outside the queue up to what keeps the leader at the minimum', () => {
    // Leader 10 of 100 shares at 5%, 20 others queued: up to 200 − 80 = 120 more shares → $120 at price 1.
    const cap = depositCap({
      leaderShares: 10n * e18,
      supply: 100n * e18,
      minShareBps: 500,
      price: e18,
      entryFeeBps: 0,
      platformEntryFeePpm: 0,
      isLeader: false,
      lockedShares: 20n * e18,
    });
    expect(cap).toBe(usd(120));
  });
});
