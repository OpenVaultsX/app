import { describe, expect, it } from 'vitest';

import type { CorePositionView } from '@/lib/types/core';

import { convertSize, quoteOrder, sizeAtPct, type OrderInput } from './orderMath';

const position = (coin: string, size: number, extra: Partial<CorePositionView> = {}): CorePositionView => ({
  coin,
  size,
  entryPx: 100,
  positionValue: Math.abs(size) * 100,
  unrealizedPnl: 0,
  liquidationPx: null,
  leverage: 5,
  leverageType: 'cross',
  markPx: 100,
  roe: 0,
  funding: null,
  ...extra,
});

const base: OrderInput = {
  isBuy: true,
  type: 'market',
  price: '',
  size: '',
  unit: 'coin',
  reduceOnly: false,
  mid: 100,
  market: { coin: 'BTC', kind: 'perp', szDecimals: 2, maxLeverage: 50 },
  strict: false,
  limits: { netAssets: null, priceBandBps: 200, maxOrderNotionalBps: 1000 },
  leverage: 5,
  account: { accountValue: 1000, withdrawable: 50, positions: [] },
};

const quote = (patch: Partial<OrderInput>) => quoteOrder({ ...base, ...patch });

describe('order price and size', () => {
  it('prices a market order off the mid with slippage and rounds the size to the market', () => {
    const q = quote({ size: '1.234' });
    expect(q.slippage).toBe(0.01);
    expect(q.limitPrice).toBe('101');
    expect(q.sizeText).toBe('1.23');
    expect(q.notional).toBeCloseTo(124.23, 9);
    expect(quote({ isBuy: false, size: '1' }).limitPrice).toBe('99');
  });

  it('reads a USD size at the order price', () => {
    const q = quote({ type: 'limit', price: '100', size: '250', unit: 'usd' });
    expect(q.coins).toBe(2.5);
    expect(q.sizeText).toBe('2.5');
  });

  it('has no price or size until both are typed', () => {
    const q = quote({ type: 'limit', price: '', size: '', mid: null });
    expect(q.limitPrice).toBe('');
    expect(q.sizeText).toBe('');
    expect(q.notional).toBe(0);
  });
});

describe('order margin', () => {
  it('needs margin for the opening part plus the taker fee', () => {
    const q = quote({ size: '1.234' });
    expect(q.marginNeeded).toBeCloseTo((1.234 * 101) / 5 + 124.23 * 0.00045, 9);
    expect(q.noMargin).toBe(false);
    expect(quote({ size: '1.234', account: { ...base.account!, withdrawable: 20 } }).noMargin).toBe(true);
  });

  it('counts only the size past the held position when flipping, nothing when reduce-only', () => {
    const account = { accountValue: 1000, withdrawable: 50, positions: [position('BTC', 1)] };
    const flip = quote({ type: 'limit', price: '100', isBuy: false, size: '1.5', account });
    expect(flip.marginNeeded).toBeCloseTo((0.5 * 100) / 5 + 150 * 0.00045, 9);
    expect(flip.held).toBe(1);
    const reduce = quote({ type: 'limit', price: '100', isBuy: false, size: '1', reduceOnly: true, account });
    expect(reduce.marginNeeded).toBeCloseTo(100 * 0.00045, 9);
  });

  it('needs no margin on spot', () => {
    const q = quote({ size: '1', market: { ...base.market, kind: 'spot' } });
    expect(q.marginNeeded).toBe(0);
    expect(q.noMargin).toBe(false);
    expect(q.liquidation).toBeNull();
  });
});

describe('strict-mode limits', () => {
  const strict = { strict: true, limits: { netAssets: 10_000_000_000n, priceBandBps: 100, maxOrderNotionalBps: 1000 } };

  it('keeps market slippage inside the price band and caps the notional', () => {
    const q = quote({ ...strict, size: '1' });
    expect(q.slippage).toBe(0.008);
    expect(q.strictMax).toBe(1000);
    expect(q.tooLarge).toBe(false);
    expect(quote({ ...strict, type: 'limit', price: '100', size: '10.01' }).tooLarge).toBe(true);
  });

  it('flags a limit price outside the band around the mid', () => {
    expect(quote({ ...strict, type: 'limit', price: '102', size: '1' }).outOfBand).toBe(true);
    expect(quote({ ...strict, type: 'limit', price: '100.5', size: '1' }).outOfBand).toBe(false);
    expect(quote({ type: 'limit', price: '102', size: '1' }).outOfBand).toBe(false);
  });
});

describe('size slider', () => {
  it('sizes 100% as margin × leverage less the fee, capped by the strict limit', () => {
    const account = { accountValue: 1000, withdrawable: 100, positions: [] };
    expect(quote({ account, leverage: 10 }).available).toBeCloseTo(1000 / 1.0045, 9);
    const strict = quote({
      account,
      leverage: 10,
      strict: true,
      limits: { netAssets: 5_000_000_000n, priceBandBps: 200, maxOrderNotionalBps: 1000 },
      type: 'limit',
      price: '100',
      size: '2.5',
    });
    expect(strict.available).toBe(500);
    expect(strict.pct).toBe(50);
  });

  it('turns a slider position into a size in either unit', () => {
    expect(sizeAtPct(50, 500, 100, 'coin', 2)).toBe('2.5');
    expect(sizeAtPct(33, 500, 100, 'usd', 2)).toBe('165');
    expect(sizeAtPct(50, null, 100, 'coin', 2)).toBeNull();
    expect(sizeAtPct(50, 500, 0, 'coin', 2)).toBeNull();
  });

  it('rewrites a size in the other unit', () => {
    expect(convertSize(1.2345, 100, 'usd', 2)).toBe('123.45');
    expect(convertSize(1.2345, 100, 'coin', 2)).toBe('1.23');
  });
});

describe('liquidation estimate', () => {
  it('shows the current position’s price before a size is typed', () => {
    const account = { accountValue: 1000, withdrawable: 50, positions: [position('BTC', 1, { liquidationPx: 80 })] };
    expect(quote({ account }).liquidation).toBe(80);
  });

  it('estimates the price after the order at the maintenance margin', () => {
    const q = quote({ type: 'limit', price: '100', size: '100' });
    expect(q.liquidation).toBeCloseTo(100 - (1000 - 4.5 - 0.01 * 10_000) / 100, 9);
  });

  it('has none once the order closes the position', () => {
    const account = { accountValue: 1000, withdrawable: 50, positions: [position('BTC', 1)] };
    expect(quote({ type: 'limit', price: '100', isBuy: false, size: '1', account }).liquidation).toBeNull();
  });
});
