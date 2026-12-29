import { describe, expect, it } from 'vitest';
import type { Address } from 'viem';

import { fillsToTradeRows } from './fills';
import type { Fill } from './model';

const VAULT = '0x1000000000000000000000000000000000000001' as Address;
const fill = (over: Partial<Fill> = {}): Fill => ({
  time: 1_798_400_000_000,
  coin: 'BTC',
  side: 'B',
  px: 100_000,
  sz: 0.5,
  dir: 'Open Long',
  fee: 1.2,
  closedPnl: 0,
  liquidation: false,
  hash: '0xabc',
  ...over,
});

describe('fillsToTradeRows', () => {
  it('makes one trade row per fill, classed from its direction, with its notional and no share', () => {
    const [open, close] = fillsToTradeRows(
      [fill(), fill({ dir: 'Close Long', side: 'A', closedPnl: 42, hash: null, time: 1_798_400_060_000 })],
      VAULT,
      'public',
    );
    expect(open).toMatchObject({
      vault: VAULT,
      vaultKind: 'public',
      time: 1_798_400_000,
      coin: 'BTC',
      dex: null,
      side: 'B',
      class: 'open',
      sz: 0.5,
      notionalUsd: 50_000,
      avgPx: 100_000,
      closedPnl: null,
      feeUsd: 1.2,
      fraction: null,
      hash: '0xabc',
    });
    expect(close).toMatchObject({ class: 'close', closedPnl: 42, hash: null, time: 1_798_400_060 });
    expect(open.id).not.toBe(close.id);
  });

  it('marks a liquidation and reads a HIP-3 dex off the coin', () => {
    const [row] = fillsToTradeRows(
      [fill({ liquidation: true, dir: 'Liquidation: Close Long', coin: 'xyz:XYZ100' })],
      VAULT,
      'api',
    );
    expect(row.class).toBe('liquidation');
    expect(row.liquidation).toEqual({ vaultLiquidated: true, method: null });
    expect(row.dex).toBe('xyz');
  });

  it('gives a fill without a time the time 0', () => {
    expect(fillsToTradeRows([fill({ time: null })], VAULT, 'public')[0].time).toBe(0);
  });
});
