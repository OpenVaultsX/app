import { describe, expect, it } from 'vitest';

import { sortPositions } from './usePositionsTable';

const positions = [
  { coin: 'ETH', size: -2, positionValue: -300, unrealizedPnl: 5 },
  { coin: 'BTC', size: 1, positionValue: 100, unrealizedPnl: -20 },
  { coin: 'SOL', size: 3, positionValue: 200, unrealizedPnl: 40 },
];
const coins = (rows: { coin: string }[]) => rows.map((p) => p.coin);

describe('sortPositions', () => {
  it('orders by notional whatever the side, by PnL, or by coin, either way round', () => {
    expect(coins(sortPositions(positions, { key: 'notional', column: 'notional', ascending: false }))).toEqual([
      'ETH',
      'SOL',
      'BTC',
    ]);
    expect(coins(sortPositions(positions, { key: 'pnl', column: 'pnl', ascending: true }))).toEqual([
      'BTC',
      'ETH',
      'SOL',
    ]);
    expect(coins(sortPositions(positions, { key: 'coin', column: 'market', ascending: true }))).toEqual([
      'BTC',
      'ETH',
      'SOL',
    ]);
    expect(coins(positions)).toEqual(['ETH', 'BTC', 'SOL']);
  });
});
