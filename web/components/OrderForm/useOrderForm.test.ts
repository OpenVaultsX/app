import { describe, expect, it } from 'vitest';

import type { Market } from '@/lib/types/market';

import type { OrderType } from './orderMath';
import { ticketRequest } from './useOrderForm';

const market = { asset: 3, coin: 'ETH', label: 'ETH-PERP', kind: 'perp', szDecimals: 2 } as Market;
const base = {
  market,
  type: 'limit' as OrderType,
  isBuy: true,
  q: { sizeText: '1.5', limitPrice: '2000', triggerPx: '' },
  reduceOnly: false,
  tif: 'Alo' as const,
  rungs: [],
  twapMinutes: 30,
  twap: { minutes: '30', randomize: true },
  tpslOn: false,
  tpslAllowed: true,
  legs: { tp: null, sl: null },
};

describe('ticketRequest', () => {
  it('sends a limit at its time in force, a market as IOC, alone when no TP/SL is set', () => {
    expect(ticketRequest(base)).toEqual({
      kind: 'orders',
      orders: [{ asset: 3, isBuy: true, price: '2000', size: '1.5', reduceOnly: false, tif: 'Alo' }],
      grouping: 'na',
    });
    const market = ticketRequest({ ...base, type: 'market' });
    expect(market.kind === 'orders' && market.orders[0].tif).toBe('Ioc');
    // TP/SL switched on but nothing typed, or not allowed: the order goes alone.
    expect(ticketRequest({ ...base, tpslOn: true }).kind === 'orders').toBe(true);
    const blocked = ticketRequest({ ...base, tpslOn: true, tpslAllowed: false, legs: { tp: 2200, sl: null } });
    expect(blocked.kind === 'orders' && blocked.orders).toHaveLength(1);
  });

  it('groups the TP/SL legs with the entry: reduce-only market triggers on the other side, of the same size', () => {
    const request = ticketRequest({ ...base, tpslOn: true, legs: { tp: 2200, sl: 1900 } });
    if (request.kind !== 'orders') throw new Error('orders expected');
    expect(request.grouping).toBe('normalTpsl');
    expect(request.orders.slice(1)).toMatchObject([
      { isBuy: false, size: '1.5', reduceOnly: true, tif: 'Gtc', trigger: { px: '2200', isMarket: true, tpsl: 'tp' } },
      { isBuy: false, size: '1.5', reduceOnly: true, tif: 'Gtc', trigger: { px: '1900', isMarket: true, tpsl: 'sl' } },
    ]);
  });

  it('sends a TWAP with its minutes kept in range, and a scale ladder as separate orders', () => {
    expect(ticketRequest({ ...base, type: 'twap', twapMinutes: 45 })).toEqual({
      kind: 'twap',
      twap: { asset: 3, isBuy: true, size: '1.5', reduceOnly: false, minutes: 45, randomize: true },
    });
    const rungs = [
      { price: '1990', size: '0.75' },
      { price: '1980', size: '0.75' },
    ];
    const ladder = ticketRequest({ ...base, type: 'scale', rungs });
    expect(ladder).toEqual({
      kind: 'orders',
      orders: rungs.map((r) => ({ asset: 3, isBuy: true, ...r, reduceOnly: false, tif: 'Alo' })),
      grouping: 'na',
    });
  });

  it('marks a trigger order with its trigger price', () => {
    const stop = ticketRequest({ ...base, type: 'stopMarket', q: { ...base.q, triggerPx: '1950' } });
    expect(stop.kind === 'orders' && stop.orders[0]).toMatchObject({ tif: 'Gtc', trigger: { px: '1950' } });
  });
});
