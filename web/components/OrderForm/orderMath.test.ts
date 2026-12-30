import { describe, expect, it } from 'vitest';

import type { CorePositionView } from '@/lib/types/core';

import {
  clampTwapMinutes,
  closePctOfSize,
  closeQuote,
  closeSizeAtPct,
  convertSize,
  quoteOrder,
  scaleOrders,
  sizeAtPct,
  tpslGain,
  tpslOnRightSide,
  tpslPrice,
  type CloseInput,
  type OrderInput,
} from './orderMath';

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
  account: { accountValue: 1000, marginUsed: 950, withdrawable: 50, positions: [] },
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
  it('needs margin for the opening part plus the taker fee, on the size as sent', () => {
    const q = quote({ size: '1.234' });
    expect(q.marginNeeded).toBeCloseTo((1.23 * 101) / 5 + 124.23 * 0.00045, 9);
    expect(q.noMargin).toBe(false);
    expect(quote({ size: '1.234', account: { ...base.account!, marginUsed: 980, withdrawable: 20 } }).noMargin).toBe(
      true,
    );
  });

  it('margins only the size past the held position when flipping, and its fee; nothing when reduce-only', () => {
    const account = { accountValue: 1000, marginUsed: 950, withdrawable: 50, positions: [position('BTC', 1)] };
    const flip = quote({ type: 'limit', price: '100', isBuy: false, size: '1.5', account });
    expect(flip.marginNeeded).toBeCloseTo((0.5 * 100) / 5 + 50 * 0.00045, 9);
    expect(flip.held).toBe(1);
    const reduce = quote({ type: 'limit', price: '100', isBuy: false, size: '1', reduceOnly: true, account });
    expect(reduce.marginNeeded).toBe(0);
  });

  it('needs no margin on spot', () => {
    const q = quote({ size: '1', market: { ...base.market, kind: 'spot' } });
    expect(q.marginNeeded).toBe(0);
    expect(q.noMargin).toBe(false);
    expect(q.liquidation).toBeNull();
  });
});

describe('an order against the position held', () => {
  // The owner's account: long 0.18492 BTC at 40x cross, $0.02 free, the position worth about $18,300.
  const px = 99_000;
  const btc = { coin: 'BTC', kind: 'perp' as const, szDecimals: 5, maxLeverage: 40 };
  const long = position('BTC', 0.18492, { entryPx: 97_000, positionValue: 0.18492 * px, leverage: 40, markPx: px });
  const owner = { accountValue: 1024, marginUsed: 1023.98, withdrawable: 0.02, positions: [long] };
  const sell = (patch: Partial<OrderInput>) =>
    quote({ type: 'limit', price: String(px), isBuy: false, market: btc, leverage: 40, account: owner, ...patch });

  it('sells part of a long with no free margin: nothing to margin, the order goes', () => {
    const q = sell({ size: '0.1' });
    expect(q.effect).toBe('reduce');
    expect(q.closing).toBe(0.1);
    expect(q.opening).toBe(0);
    expect(q.marginNeeded).toBe(0);
    expect(q.noMargin).toBe(false);
    expect(q.sizeText).toBe('0.1');
  });

  it('closes the whole long at 100% of the slider: the position plus what the free margin opens beyond it', () => {
    const q = sell({ size: '0.18492' });
    expect(q.effect).toBe('close');
    expect(q.noMargin).toBe(false);
    const room = (0.02 * 40) / (1 + 0.00045 * 40);
    expect(q.available).toBeCloseTo(0.18492 * px + room, 6);
    expect(q.pct).toBeCloseTo(((0.18492 * px) / (0.18492 * px + room)) * 100, 6);
    // The slider's 100% sizes at least the whole position.
    expect(Number(sizeAtPct(100, q.available, q.pricing, 'coin', 5))).toBeGreaterThanOrEqual(0.18492);
  });

  it('flips only with margin for the part past the position', () => {
    const q = sell({ size: '0.3' });
    expect(q.effect).toBe('flip');
    expect(q.closing).toBeCloseTo(0.18492, 9);
    expect(q.opening).toBeCloseTo(0.11508, 9);
    const openingNotional = 0.11508 * px;
    expect(q.marginNeeded).toBeCloseTo(openingNotional / 40 + openingNotional * 0.00045, 6);
    expect(q.noMargin).toBe(true);
    expect(
      sell({ size: '0.3', account: { ...owner, accountValue: 5000, marginUsed: 0, withdrawable: 5000 } }).noMargin,
    ).toBe(false);
  });

  it('closes with zero free margin: the slider is the position alone and 100% is the whole of it', () => {
    const q = sell({ size: '0.18492', account: { ...owner, marginUsed: 1024, withdrawable: 0 } });
    expect(q.noMargin).toBe(false);
    expect(q.available).toBeCloseTo(0.18492 * px, 6);
    expect(q.pct).toBeCloseTo(100, 9);
    expect(sizeAtPct(100, q.available, q.pricing, 'coin', 5)).toBe('0.18492');
    expect(sizeAtPct(50, q.available, q.pricing, 'coin', 5)).toBe('0.09246');
  });

  it('buys against a short the same way', () => {
    const account = { accountValue: 1000, marginUsed: 1000, withdrawable: 0, positions: [position('BTC', -2)] };
    const reduce = quote({ type: 'limit', price: '100', isBuy: true, size: '1', account });
    expect(reduce.effect).toBe('reduce');
    expect(reduce.marginNeeded).toBe(0);
    expect(reduce.available).toBe(200);
    const flip = quote({ type: 'limit', price: '100', isBuy: true, size: '3', account });
    expect(flip.effect).toBe('flip');
    expect(flip.opening).toBe(1);
    expect(flip.marginNeeded).toBeCloseTo(100 / 5 + 100 * 0.00045, 9);
    expect(flip.noMargin).toBe(true);
  });

  it('adds to the side held and opens where nothing is held', () => {
    const account = { accountValue: 1000, marginUsed: 950, withdrawable: 50, positions: [position('BTC', 1)] };
    const add = quote({ type: 'limit', price: '100', isBuy: true, size: '0.5', account });
    expect(add.effect).toBe('add');
    expect(add.opening).toBe(0.5);
    expect(add.marginNeeded).toBeCloseTo(50 / 5 + 50 * 0.00045, 9);
    expect(quote({ type: 'limit', price: '100', size: '0.5' }).effect).toBe('open');
    expect(quote({ type: 'limit', price: '100', size: '' }).effect).toBeNull();
  });

  it('stops a reduce-only order at the position and refuses one with nothing to reduce', () => {
    const account = { accountValue: 1000, marginUsed: 950, withdrawable: 50, positions: [position('BTC', 1)] };
    const capped = quote({ type: 'limit', price: '100', isBuy: false, size: '5', reduceOnly: true, account });
    expect(capped.sizeText).toBe('1');
    expect(capped.effect).toBe('close');
    expect(capped.available).toBe(100);
    expect(capped.nothingToReduce).toBe(false);
    const sameSide = quote({ type: 'limit', price: '100', isBuy: true, size: '1', reduceOnly: true, account });
    expect(sameSide.sizeText).toBe('');
    expect(sameSide.nothingToReduce).toBe(true);
    expect(quote({ type: 'limit', price: '100', size: '1', reduceOnly: true }).nothingToReduce).toBe(true);
  });

  it('margins isolated and cross the same, but estimates liquidation only for cross', () => {
    const cross = {
      accountValue: 1000,
      marginUsed: 1000,
      withdrawable: 0,
      positions: [position('BTC', 1, { liquidationPx: 81 })],
    };
    const isolated = {
      ...cross,
      positions: [position('BTC', 1, { liquidationPx: 81, leverageType: 'isolated' as const })],
    };
    const flipCross = quote({ type: 'limit', price: '100', isBuy: false, size: '1.5', account: cross });
    const flipIsolated = quote({ type: 'limit', price: '100', isBuy: false, size: '1.5', account: isolated });
    expect(flipIsolated.marginNeeded).toBe(flipCross.marginNeeded);
    expect(flipIsolated.effect).toBe('flip');
    expect(typeof flipCross.liquidation).toBe('number');
    expect(flipIsolated.liquidation).toBeNull();
    const reduceIsolated = quote({ type: 'limit', price: '100', isBuy: false, size: '0.5', account: isolated });
    expect(reduceIsolated.liquidation).toBe(81);
    expect(quote({ type: 'limit', price: '100', isBuy: false, size: '1', account: isolated }).liquidation).toBeNull();
  });

  it('leaves a reduce-only perp order out of a public vault’s notional cap', () => {
    const strict = {
      strict: true,
      limits: { netAssets: 1_000_000_000n, priceBandBps: 100, maxOrderNotionalBps: 1000 },
    };
    const account = { accountValue: 1000, marginUsed: 1000, withdrawable: 0, positions: [position('BTC', 5)] };
    const reduceOnly = quote({
      ...strict,
      type: 'limit',
      price: '100',
      isBuy: false,
      size: '5',
      reduceOnly: true,
      account,
    });
    expect(reduceOnly.strictMax).toBe(100);
    expect(reduceOnly.notional).toBe(500);
    expect(reduceOnly.tooLarge).toBe(false);
    expect(reduceOnly.available).toBe(500);
    const plain = quote({ ...strict, type: 'limit', price: '100', isBuy: false, size: '5', account });
    expect(plain.tooLarge).toBe(true);
    expect(plain.available).toBe(100);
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
    const account = { accountValue: 1000, marginUsed: 900, withdrawable: 100, positions: [] };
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
    const account = {
      accountValue: 1000,
      marginUsed: 950,
      withdrawable: 50,
      positions: [position('BTC', 1, { liquidationPx: 80 })],
    };
    expect(quote({ account }).liquidation).toBe(80);
  });

  it('estimates the price after the order by Hyperliquid’s formula', () => {
    // liq = price − side × (account value − maintenance) / size / (1 − l × side), l = 1 / (2 × 50).
    const q = quote({ type: 'limit', price: '100', size: '100' });
    expect(q.liquidation).toBeCloseTo(100 - (1000 - 4.5 - 0.01 * 10_000) / 100 / (1 - 0.01), 9);
  });

  it('keeps the other positions at their own maintenance, so a tiny order barely moves the estimate', () => {
    // A 3x market (l = 1/6) next to $20,000 of 40x positions whose maintenance Hyperliquid reports as $250: the other
    // positions' notional must not be charged this market's 16.7% (that made the estimate jump with the size).
    const others = [position('BTC', 100, { positionValue: 20_000, leverage: 40 })];
    const account = { accountValue: 1000, marginUsed: 500, withdrawable: 0, positions: others, maintenanceMargin: 250 };
    const market = { coin: 'DAO', kind: 'perp' as const, szDecimals: 1, maxLeverage: 3 };
    const at = (size: string) => quote({ type: 'limit', price: '100', size, market, account }).liquidation!;
    const l = 1 / 6;
    const expected = (s: number) => 100 - (1000 - s * 100 * 0.00045 - 250 - l * s * 100) / s / (1 - l);
    expect(at('0.2')).toBeNull(); // the account carries it far below zero
    expect(at('20')).toBeCloseTo(expected(20), 9);
    expect(at('21')).toBeCloseTo(expected(21), 9);
    expect(Math.abs(at('21') - at('20'))).toBeLessThan(3);
  });

  it('counts a market order at the mid it fills around, not at its slippage limit', () => {
    const limit = quote({ type: 'limit', price: '100', size: '100' }).liquidation!;
    expect(quote({ type: 'market', size: '100' }).liquidation).toBeCloseTo(limit, 9);
  });

  it('has none once the order closes the position', () => {
    const account = { accountValue: 1000, marginUsed: 950, withdrawable: 50, positions: [position('BTC', 1)] };
    expect(quote({ type: 'limit', price: '100', isBuy: false, size: '1', account }).liquidation).toBeNull();
  });
});

describe('trigger orders', () => {
  it('prices a stop market off its trigger with slippage and rounds the trigger', () => {
    const q = quote({ type: 'stopMarket', isBuy: false, triggerPrice: '95.1234', size: '1' });
    expect(q.triggerPx).toBe('95.123');
    expect(q.limitPrice).toBe('90.367');
    expect(quote({ type: 'takeMarket', isBuy: true, triggerPrice: '105', size: '1' }).limitPrice).toBe('110.25');
  });

  it('takes the typed limit price for a stop or take limit, and the mid for a TWAP', () => {
    expect(quote({ type: 'stopLimit', triggerPrice: '95', price: '94.5', size: '1' }).limitPrice).toBe('94.5');
    expect(quote({ type: 'takeLimit', triggerPrice: '110', price: '', size: '1' }).limitPrice).toBe('');
    expect(quote({ type: 'twap', size: '2' }).limitPrice).toBe('100');
    expect(quote({ type: 'twap', size: '2' }).notional).toBe(200);
  });

  it('flags an order under Hyperliquid’s $10 minimum', () => {
    expect(quote({ type: 'limit', price: '100', size: '0.05' }).tooSmall).toBe(true);
    expect(quote({ type: 'limit', price: '100', size: '0.1' }).tooSmall).toBe(false);
    expect(quote({ type: 'limit', price: '100', size: '' }).tooSmall).toBe(false);
  });
});

describe('closing part of a position', () => {
  it('turns a slider share into coins, the whole position at 100%', () => {
    expect(closeSizeAtPct(-1.2345, 100, 4)).toBe('1.2345');
    expect(closeSizeAtPct(1.2345, 50, 4)).toBe('0.6172');
    expect(closeSizeAtPct(1.2345, 0, 4)).toBe('0');
    expect(closeSizeAtPct(0.3, 100, 1)).toBe('0.3');
  });

  it('reads a size back as a share of the position', () => {
    expect(closePctOfSize(0.5, -2)).toBe(25);
    expect(closePctOfSize(3, 2)).toBe(100);
    expect(closePctOfSize(0, 2)).toBe(0);
    expect(closePctOfSize(1, 0)).toBe(0);
  });
});

describe('close dialog', () => {
  const long = position('BTC', 2, { entryPx: 90, markPx: 100 });
  const base: CloseInput = {
    position: long,
    market: { szDecimals: 2, kind: 'perp' },
    mid: 100,
    type: 'market',
    price: '',
    size: '2',
    unit: 'coin',
    strict: false,
    priceBandBps: 200,
  };
  const close = (patch: Partial<CloseInput>) => closeQuote({ ...base, ...patch });

  it('closes the whole long at market: a sell IOC within the slippage of the mid, PnL at the mid', () => {
    const q = close({});
    expect(q.pct).toBe(100);
    expect(q.sizeText).toBe('2');
    expect(q.sentPrice).toBe('99');
    expect(q.pricing).toBe(100);
    expect(q.usd).toBe(200);
    expect(q.pnl).toBe(20);
    expect(q.canSend).toBe(true);
  });

  it('closes the share the slider sets, to the lot, and never more than the position', () => {
    const half = close({ size: closeSizeAtPct(long.size, 50, 2) });
    expect(half.sizeText).toBe('1');
    expect(half.pct).toBe(50);
    expect(half.pnl).toBe(10);
    expect(close({ size: '7' }).sizeText).toBe('2');
    expect(close({ size: '150', unit: 'usd' }).sizeText).toBe('1.5');
    const nothing = close({ size: '' });
    expect(nothing.pnl).toBeNull();
    expect(nothing.canSend).toBe(false);
  });

  it('buys back a short, and falls back to the mark price without a mid', () => {
    const short = close({ position: position('BTC', -1, { entryPx: 110, markPx: 104 }), size: '1', mid: null });
    expect(short.reference).toBe(104);
    expect(short.sentPrice).toBe('105.04');
    expect(short.pnl).toBeCloseTo(6, 9);
  });

  it('limit: the typed price is sent and a strict vault refuses one outside its band', () => {
    const limit = close({ type: 'limit', price: '101.5', size: '1' });
    expect(limit.sentPrice).toBe('101.5');
    expect(limit.pnl).toBeCloseTo(11.5, 9);
    expect(limit.canSend).toBe(true);
    expect(close({ type: 'limit', price: '', size: '1' }).canSend).toBe(false);
    const far = close({ type: 'limit', price: '103', size: '1', strict: true, priceBandBps: 100 });
    expect(far.outOfBand).toBe(true);
    expect(far.canSend).toBe(false);
    expect(close({ type: 'market', size: '1', strict: true, priceBandBps: 100 }).sentPrice).toBe('99.2');
  });
});

describe('take profit and stop loss', () => {
  it('puts a long’s TP above and SL below the entry, a short’s the other way', () => {
    expect(tpslPrice('tp', 100, 5, 'pct', true, 1)).toBe(105);
    expect(tpslPrice('sl', 100, 5, 'pct', true, 1)).toBe(95);
    expect(tpslPrice('tp', 100, 5, 'pct', false, 1)).toBe(95);
    expect(tpslPrice('sl', 100, 5, 'pct', false, 1)).toBe(105);
  });

  it('reads a USD gain as PnL on the size', () => {
    expect(tpslPrice('tp', 100, 50, 'usd', true, 2)).toBe(125);
    expect(tpslPrice('sl', 100, 50, 'usd', false, 2)).toBe(125);
    expect(tpslPrice('tp', 100, 50, 'usd', true, 0)).toBeNull();
    expect(tpslPrice('sl', 10, 50, 'usd', true, 2)).toBeNull();
    expect(tpslPrice('tp', 0, 5, 'pct', true, 1)).toBeNull();
  });

  it('converts a price back to the gain and loss it means, and round-trips', () => {
    expect(tpslGain('tp', 100, 105, true, 2)).toEqual({ pct: 5, usd: 10 });
    expect(tpslGain('sl', 100, 95, true, 2)).toEqual({ pct: 5, usd: 10 });
    expect(tpslGain('tp', 100, 95, false, 2)).toEqual({ pct: 5, usd: 10 });
    expect(tpslGain('sl', 100, 105, true, 2).pct).toBe(-5);
    const px = tpslPrice('sl', 2345.6, 7.5, 'pct', false, 0.4)!;
    expect(tpslGain('sl', 2345.6, px, false, 0.4).pct).toBeCloseTo(7.5, 9);
  });

  it('knows which side of the reference each must sit on', () => {
    expect(tpslOnRightSide('tp', 100, 101, true)).toBe(true);
    expect(tpslOnRightSide('tp', 100, 99, true)).toBe(false);
    expect(tpslOnRightSide('sl', 100, 99, true)).toBe(true);
    expect(tpslOnRightSide('sl', 100, 101, false)).toBe(true);
    expect(tpslOnRightSide('tp', 100, 100, true)).toBe(false);
  });
});

describe('scale orders', () => {
  const base = { start: 100, end: 90, count: 5, skew: 1, totalCoins: 10, szDecimals: 2, kind: 'perp' as const };

  it('spaces the rungs evenly and splits the size equally at skew 1', () => {
    const rungs = scaleOrders(base);
    expect(rungs.map((r) => r.price)).toEqual(['100', '97.5', '95', '92.5', '90']);
    expect(rungs.map((r) => r.size)).toEqual(['2', '2', '2', '2', '2']);
  });

  it('grows the sizes linearly to the skew and never exceeds the total', () => {
    const rungs = scaleOrders({ ...base, skew: 3, count: 3 });
    expect(rungs.map((r) => r.size)).toEqual(['1.66', '3.33', '5']);
    expect(rungs.reduce((sum, r) => sum + Number(r.size), 0)).toBeLessThanOrEqual(10);
    expect(scaleOrders({ ...base, start: 90, end: 100, count: 2 }).map((r) => r.price)).toEqual(['90', '100']);
  });

  it('drops rungs that round to nothing and refuses bad input', () => {
    expect(scaleOrders({ ...base, totalCoins: 0.03, count: 4 })).toHaveLength(0);
    expect(scaleOrders({ ...base, count: 1 })).toEqual([]);
    expect(scaleOrders({ ...base, start: 0 })).toEqual([]);
  });
});

describe('TWAP running time', () => {
  it('keeps the minutes within what the exchange takes', () => {
    expect(clampTwapMinutes(30)).toBe(30);
    expect(clampTwapMinutes(2)).toBe(5);
    expect(clampTwapMinutes(10_000)).toBe(1440);
    expect(clampTwapMinutes(NaN)).toBe(5);
  });
});

describe('closing in USD', () => {
  it('a USD size worth the whole position closes all of it, with no dust left', () => {
    const position = { coin: 'BTC', size: 0.18492, entryPx: 48140, unrealizedPnl: 0, liquidationPx: null } as never;
    const market = { label: 'BTC-PERP', szDecimals: 5, kind: 'perp' } as never;
    const usd = String(Math.round(0.18492 * 48335.4 * 100) / 100);
    const q = closeQuote({
      position,
      market,
      mid: 48335.4,
      type: 'market',
      price: '',
      size: usd,
      unit: 'usd',
      strict: false,
      priceBandBps: 100,
    } as never);
    expect(q.sizeText).toBe('0.18492');
  });
});

describe('available to trade', () => {
  it('is the account value less the margin used, not withdrawable (which keeps 10% of the notional back)', () => {
    // A vault on 2026-12-28: $1,123.75 of value, $905.69 of margin on $14,275 of positions; Hyperliquid answers
    // withdrawable 0 (transfer margin max(905.69, 1,427.5) > value) while $218.06 is free for new positions.
    const account = { accountValue: 1123.75, marginUsed: 905.69, withdrawable: 0, positions: [] };
    const q = quote({ size: '0.001', account });
    expect(q.freeMargin).toBeCloseTo(218.06, 2);
    expect(q.noMargin).toBe(false);
  });
});
