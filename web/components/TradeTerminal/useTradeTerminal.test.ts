import { describe, expect, it } from 'vitest';

import type { CoreAccountView, CorePositionView } from '@/lib/types/core';
import type { Market } from '@/lib/types/market';

import { priceDecimalsOf, remarkAccount } from './useTradeTerminal';

const position = (over: Partial<CorePositionView>): CorePositionView => ({
  ...{ coin: 'BTC', size: 1, entryPx: 100, positionValue: 100, unrealizedPnl: 0, liquidationPx: null },
  ...{ leverage: 10, leverageType: 'cross', markPx: 100, roe: 0, funding: null },
  ...over,
});
const account = (positions: CorePositionView[]): CoreAccountView => ({
  ...{ accountValue: 1000, marginUsed: 10, withdrawable: 990, exposure: 100, maintenanceMargin: null },
  ...{ positions, openOrders: [], spot: [] },
});

describe('remarkAccount', () => {
  it('re-marks main-dex positions at the live price and moves the account with them', () => {
    const marked = remarkAccount(account([position({})]), () => 110, [{ coin: 'BTC', maxLeverage: 20 }]);
    expect(marked?.positions[0]).toMatchObject({ markPx: 110, positionValue: 110, unrealizedPnl: 10, roe: 1 });
    expect(marked).toMatchObject({ accountValue: 1010, marginUsed: 11, withdrawable: 999, exposure: 110 });
    // Half the initial margin at the market's max leverage.
    expect(marked?.maintenanceMargin).toBeCloseTo(110 / 40);
  });

  it('leaves the main account alone for a HIP-3 position, and a position without a price as read', () => {
    const hip3 = remarkAccount(account([position({ coin: 'xyz:A', dex: 'xyz' })]), () => 110, []);
    expect(hip3).toMatchObject({ accountValue: 1000, marginUsed: 10, withdrawable: 990 });
    expect(hip3?.positions[0].unrealizedPnl).toBe(10);
    const unpriced = remarkAccount(account([position({ unrealizedPnl: 3 })]), () => NaN, []);
    expect(unpriced?.positions[0].unrealizedPnl).toBe(3);
    expect(remarkAccount(undefined, () => 1, [])).toBeUndefined();
  });
});

describe('priceDecimalsOf', () => {
  const market = (kind: Market['kind'], szDecimals: number) => ({ kind, szDecimals }) as Market;
  it('keeps to Hyperliquid’s decimals: 6 − szDecimals for perps, 8 − szDecimals for spot, one above 1000', () => {
    expect(priceDecimalsOf(market('perp', 2), 50)).toBe(4);
    expect(priceDecimalsOf(market('spot', 0), 0.5)).toBe(6);
    expect(priceDecimalsOf(market('perp', 5), 60000)).toBe(1);
    expect(priceDecimalsOf(undefined, null)).toBe(2);
  });
});
