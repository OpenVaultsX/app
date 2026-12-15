import { describe, expect, it } from 'vitest';

import messages from '@/i18n/messages.json';
import { vaultConstants } from '@/lib/contracts/generated/constants';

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
  closeSlippageBps: 100,
  supply: 10_000n * e18,
  heldShares: 10_000n * e18,
  strict: true,
  idle: 0n,
  freeOnCore: usd(5000),
  exposure: usd(50_000),
  unclosedOut: 0n,
  unclosedSince: 0,
  now: 1_000_000,
};

describe('withdrawQuote', () => {
  it('pays shares × price when nothing is due and margin is free', () => {
    const q = withdrawQuote(base);
    expect(q.assets).toBe(usd(1000));
    expect(q.closes).toBe(false);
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

  it('closes the withdrawer’s share when margin is short: close fee kept, worst-case slippage held back', () => {
    // 1000 of 10000 shares → 10% of $50,000 = $5,000 closed: 0.05% close fee kept, 1% cap + 0.05% taker held back.
    const q = withdrawQuote({ ...base, freeOnCore: usd(500) });
    expect(q.closes).toBe(true);
    expect(q.closedNotional).toBe(usd(5000));
    expect(q.closeFee).toBe(usd(55));
    expect(q.heldBack).toBe(usd(52.5));
    expect(q.assets).toBe(usd(945));
    // An API vault: close fee and the base taker fee, no slippage held back.
    const api = withdrawQuote({ ...base, freeOnCore: usd(500), strict: false });
    expect(api.closeFee).toBe(usd(5));
    expect(api.heldBack).toBe(0n);
  });

  it('a withdrawal above 10% of the holder’s own position closes its share even with margin free', () => {
    expect(withdrawQuote({ ...base, heldShares: 10_000n * e18 }).closes).toBe(false);
    expect(withdrawQuote({ ...base, heldShares: 9_999n * e18 }).closes).toBe(true);
  });

  it('counts idle HyperEVM USDC with free HyperCore USDC before closing', () => {
    expect(withdrawQuote({ ...base, freeOnCore: usd(600), idle: usd(400) }).closes).toBe(false);
    expect(withdrawQuote({ ...base, freeOnCore: usd(600), idle: usd(399) }).closes).toBe(true);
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
    platformEntryFeeBps: 0,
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
  it('counts earlier unclosed withdrawals in the 10% rule within the window', () => {
    // 9% of the holder’s position, after 2% already went out unclosed today: 11%, so it closes, as the contract does.
    const q = { ...base, shares: 900n * e18, heldShares: 10_000n * e18, freeOnCore: usd(5000) };
    expect(withdrawQuote(q).closes).toBe(false);
    expect(withdrawQuote({ ...q, unclosedOut: usd(200), unclosedSince: q.now - 3600 }).closes).toBe(true);
    expect(withdrawQuote({ ...q, unclosedOut: usd(200), unclosedSince: q.now - 86_400 }).closes).toBe(false);
  });

  it('the deposit cap counts both fees: the contract checks the shares the deposit mints', () => {
    // Leader 10 of 100 shares at 5%: 100 more shares at price 1. With 1% platform and 1% entry fee the deposit can
    // be 100 / 0.99 / 0.99.
    const cap = depositCap({
      leaderShares: 10n * e18,
      supply: 100n * e18,
      minShareBps: 500,
      price: e18,
      entryFeeBps: 100,
      platformEntryFeeBps: 100,
      isLeader: false,
    });
    expect(cap).toBe(102030405n);
  });

  it('takes the platform fee first, then the entry fee on the rest', () => {
    // 1000 USDC, 1% platform, 1% entry: 990 after the platform fee, 980.1 after the entry fee.
    const q = depositQuote({ assets: usd(1000), price: e18, entryFeeBps: 100, platformEntryFeeBps: 100 });
    expect(q.platformFee).toBe(usd(10));
    expect(q.entryFee).toBe(usd(9.9));
    expect(q.shares).toBe(9801n * 10n ** 17n);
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

  it('keeps the numbers in the copy in line with the contract', () => {
    // The texts say "10%" for the closing rule; change both together.
    expect(vaultConstants.UNCLOSED_WITHDRAWAL_BPS).toBe(1000n);
    expect(messages.en.InvestPanel.withdrawNote).toContain('over 10% of your own position');
    expect(messages.en.InvestPanel.withdrawNoteApi).toContain('over 10% of your own position');
  });
});
