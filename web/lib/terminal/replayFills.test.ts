import { describe, expect, it } from 'vitest';

import { direction, openCoins, replayFills, type RawFill } from './replayFills';

const fill = (key: string, delta: number, px: number, maker = false): RawFill => ({
  kind: 'fill',
  key,
  coin: 'BTC',
  delta,
  px,
  maker,
});

describe('direction', () => {
  it('names opens, closes and flips as Hyperliquid does', () => {
    expect(direction(0, 1)).toBe('Open Long');
    expect(direction(0, -1)).toBe('Open Short');
    expect(direction(1, 1)).toBe('Open Long');
    expect(direction(2, -1)).toBe('Close Long');
    expect(direction(-2, 2)).toBe('Close Short');
    expect(direction(1, -3)).toBe('Long > Short');
    expect(direction(-1, 3)).toBe('Short > Long');
  });
});

describe('replayFills', () => {
  it('realizes PnL at the average entry and charges taker or maker fees', () => {
    const out = replayFills([fill('a', 1, 100), fill('b', 1, 200), fill('c', -1, 300, true)], 0.045, 0.015);
    expect(out.map((f) => f.dir)).toEqual(['Close Long', 'Open Long', 'Open Long']);
    // Average entry 150, sold one at 300.
    expect(out[0].closedPnl).toBeCloseTo(150);
    expect(out[0].fee).toBeCloseTo(300 * 0.00015);
    expect(out[2].fee).toBeCloseTo(100 * 0.00045);
    expect(out[2].closedPnl).toBe(0);
  });

  it('closes a short at a loss and reopens past zero at the fill price', () => {
    const out = replayFills([fill('a', -2, 100), fill('b', 3, 110)], 0, 0);
    expect(out[0].dir).toBe('Short > Long');
    expect(out[0].closedPnl).toBeCloseTo(-20);
    const after = replayFills([fill('a', -2, 100), fill('b', 3, 110), fill('c', -1, 120)], 0, 0);
    // The long of 1 opened at 110 is closed at 120.
    expect(after[0].closedPnl).toBeCloseTo(10);
  });

  it('turns a liquidation into a closing fill at the mark', () => {
    const raw: RawFill[] = [fill('a', 2, 100), { kind: 'liquidation', key: 'l', coin: 'BTC', px: 90 }];
    const out = replayFills(raw, 0.045, 0.015);
    expect(out[0]).toMatchObject({ dir: 'Liquidation: Close Long', side: 'A', sz: 2, liquidation: true, fee: null });
    expect(out[0].closedPnl).toBeCloseTo(-20);
    expect(openCoins(raw)).toEqual([]);
    expect(openCoins([fill('a', 2, 100)])).toEqual(['BTC']);
  });

  it('lists spot fills as Buy and Sell at their own fee, outside positions and liquidations', () => {
    const spot = (key: string, delta: number, px: number): RawFill => ({
      kind: 'fill',
      key,
      coin: '@107',
      delta,
      px,
      maker: false,
      feePct: 0.07,
    });
    const raw: RawFill[] = [
      spot('s1', 3, 65),
      spot('s2', -1, 66),
      { kind: 'liquidation', key: 'l', coin: '@107', px: 50 },
    ];
    const out = replayFills(raw, 0.045, 0.015);
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({ dir: 'Sell', side: 'A', sz: 1, closedPnl: 0 });
    expect(out[1]).toMatchObject({ dir: 'Buy', side: 'B', sz: 3 });
    expect(out[1].fee).toBeCloseTo((3 * 65 * 0.07) / 100);
    expect(openCoins(raw)).toEqual([]);
  });
});
