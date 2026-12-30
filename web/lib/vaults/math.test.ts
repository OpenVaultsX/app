import { describe, expect, it } from 'vitest';

import {
  accountFigures,
  depositCap,
  depositQuote,
  emergencyBandBps,
  leaderWithdrawCap,
  pastDrawdownLimit,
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
  maxSlippageBps: 50,
  takerFeeBps: 5,
  supply: 10_000n * e18,
  strict: true,
  perps: [] as bigint[],
  spots: [] as bigint[],
};

describe('withdrawQuote', () => {
  it('pays shares × price when the vault holds nothing to close', () => {
    const q = withdrawQuote(base);
    expect(q.assets).toBe(usd(1000));
    expect(q.closes).toBe(false);
    expect(q.closeCharge).toBe(0n);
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

  it('charges band + taker fee + close fee on its share of every position, kept by the vault', () => {
    // 1000 of 10000 shares → 10% of $20,000 = $2,000 closed: 0.5% + 0.05% + 0.05% of it is $12.
    const q = withdrawQuote({ ...base, perps: [usd(20_000)] });
    expect(q.closes).toBe(true);
    expect(q.closedNotional).toBe(usd(2000));
    expect(q.sendable).toBe(usd(2000));
    expect(q.closeCharge).toBe(usd(12));
    expect(q.assets).toBe(usd(988));
    // An API vault: the same charge on the same share.
    const api = withdrawQuote({ ...base, perps: [usd(20_000)], strict: false });
    expect(api.closeCharge).toBe(usd(12));
    expect(api.assets).toBe(usd(988));
  });

  it('charges a slice under the exchange’s 10 USD minimum but does not send it (public vault)', () => {
    // 10% of $99 is $9.90: charged, not sent. 10% of $100 is sent.
    const small = withdrawQuote({ ...base, perps: [usd(99)] });
    expect(small.closes).toBe(false);
    expect(small.closedNotional).toBe(usd(9.9));
    expect(small.closeCharge).toBe(usd(0.0594));
    const two = withdrawQuote({ ...base, perps: [usd(99), usd(100)] });
    expect(two.closedNotional).toBe(usd(19.9));
    expect(two.sendable).toBe(usd(10));
    expect(two.sliceCount).toBe(1);
    // An API vault sends its whole share of the perps; a held token's slice follows the minimum.
    expect(withdrawQuote({ ...base, perps: [usd(99)], strict: false }).closes).toBe(true);
    expect(withdrawQuote({ ...base, spots: [usd(99)], strict: false }).closes).toBe(false);
  });

  it('the band is the withdrawer’s choice', () => {
    const q = withdrawQuote({ ...base, perps: [usd(20_000)], maxSlippageBps: 200 });
    expect(q.closeCharge).toBe(usd(42));
    expect(q.assets).toBe(usd(958));
  });

  it('never charges more than the withdrawal is worth', () => {
    const q = withdrawQuote({ ...base, maxSlippageBps: 500, perps: [usd(10_000_000)] });
    expect(q.closeCharge).toBe(q.gross);
    expect(q.assets).toBe(0n);
  });

  it('sizes the slices on the shares burned, after the performance fee', () => {
    // Price 1.25: a $250 gain on 1000 shares, $50 fee = 40 shares; 960 of 10,000 shares burned close 9.6% of $20,000.
    const q = withdrawQuote({ ...base, price: (125n * e18) / 100n, perps: [usd(20_000)] });
    expect(q.feeShares).toBe(40n * e18);
    expect(q.closedNotional).toBe(usd(1920));
    expect(q.closeCharge).toBe(usd(11.52));
  });

  it('uses the platform’s taker fee as set', () => {
    const q = withdrawQuote({ ...base, perps: [usd(20_000)], takerFeeBps: 0 });
    expect(q.closeCharge).toBe(usd(11));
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

describe('accountFigures', () => {
  const position = (size: number, value: number, pnl: number, leverage = 5, liq: number | null = null, mark = 100) => ({
    coin: 'X',
    size,
    entryPx: mark,
    positionValue: value,
    unrealizedPnl: pnl,
    liquidationPx: liq,
    leverage,
    leverageType: 'cross' as const,
    markPx: mark,
    roe: 0,
    funding: null,
  });

  it('splits long and short, nets them, and measures leverage on the account value', () => {
    const f = accountFigures([position(1, 6000, 100), position(-1, 4000, -50)], 2000, 2000);
    expect(f.long).toBe(6000);
    expect(f.short).toBe(4000);
    expect(f.net).toBe(2000);
    expect(f.leverage).toBe(5);
    expect(f.usage).toBe(1);
    expect(f.unrealized).toBe(50);
    expect(f.roe).toBeCloseTo(50 / 2000);
    expect(f.inProfit).toBe(1);
  });

  it('takes the nearest liquidation and has no leverage on an empty account', () => {
    const f = accountFigures([position(1, 100, 0, 5, 80, 100), position(1, 100, 0, 5, 95, 100)], 0, 0);
    expect(f.nearestLiquidation).toBeCloseTo(0.05);
    expect(f.leverage).toBeNull();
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

describe('pendingBurned in the minimum-share caps', () => {
  const e18 = 10n ** 18n;
  it('counts the burned shares of unresolved withdrawals with the supply, as the contract does', () => {
    // Leader 600 of 10,000 shares at a 5% minimum: 2,000 unresolved burned shares may come back.
    const base = { leaderShares: 600n * e18, supply: 10_000n * e18, minShareBps: 500, stopped: false };
    const without = leaderWithdrawCap(base)!;
    const withPending = leaderWithdrawCap({ ...base, pendingBurned: 2000n * e18 })!;
    expect(withPending).toBeLessThan(without);
    // (L − s)·BPS = (S + P − s)·m  ⇒  s = (L·BPS − (S + P)·m) / (BPS − m)
    expect(withPending).toBe((600n * e18 * 10_000n - 12_000n * e18 * 500n) / 9500n);
    const cap = depositCap({
      leaderShares: 600n * e18,
      supply: 10_000n * e18,
      minShareBps: 500,
      price: e18,
      entryFeeBps: 0,
      platformEntryFeePpm: 0,
      isLeader: false,
    })!;
    const capWithPending = depositCap({
      leaderShares: 600n * e18,
      supply: 10_000n * e18,
      minShareBps: 500,
      price: e18,
      entryFeeBps: 0,
      platformEntryFeePpm: 0,
      isLeader: false,
      pendingBurned: 2000n * e18,
    })!;
    // Room is 12,000 − 10,000 = 2,000 shares without, none with 2,000 pending.
    expect(cap).toBe(2000n * 10n ** 6n);
    expect(capWithPending).toBe(0n);
  });
});
