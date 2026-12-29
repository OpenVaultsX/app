import { describe, expect, it } from 'vitest';

import { BIG_TRADE_MIN_FRACTION, BIG_TRADE_MIN_USD, TRADE_GAP_S, TRADE_SPAN_MAX_S } from './thresholds';
import {
  classOf,
  continuesBurst,
  dexOf,
  groupFills,
  isLargeTrade,
  isTwapFill,
  tradeFraction,
  tradeOf,
  type TradeFill,
} from './trades';

/** Fills in the shape of `userFills` / the node's fills lines (knowledge E5) with placeholder addresses. */
const VAULT = '0x1000000000000000000000000000000000000001';
const OTHER = '0x1000000000000000000000000000000000000009';
const T0 = 1_798_400_000_000;
let tid = 100;
const fill = (over: Partial<TradeFill> & { time: number }): TradeFill => ({
  tid: tid++,
  coin: 'BTC',
  side: 'A',
  px: '50000',
  sz: '0.05',
  dir: 'Close Long',
  closedPnl: '80.25',
  fee: '1.1',
  feeToken: 'USDC',
  hash: '0x' + 'ab'.repeat(32),
  ...over,
});

describe('classOf', () => {
  it('maps the dir strings seen live to the six classes', () => {
    expect(classOf({ dir: 'Open Long' }, VAULT)).toBe('open');
    expect(classOf({ dir: 'Open Short' }, VAULT)).toBe('open');
    expect(classOf({ dir: 'Close Short' }, VAULT)).toBe('close');
    expect(classOf({ dir: 'Long > Short' }, VAULT)).toBe('flip');
    expect(classOf({ dir: 'Short > Long' }, VAULT)).toBe('flip');
    expect(classOf({ dir: 'Auto-Deleveraging' }, VAULT)).toBe('adl');
    expect(classOf({ dir: 'Settlement' }, VAULT)).toBe('settlement');
  });

  it('liquidation of the vault wins over dir; a backstop fill is ADL; the vault as taker keeps its dir', () => {
    expect(
      classOf({ dir: 'Close Long', liquidation: { liquidatedUser: VAULT.toUpperCase(), method: 'market' } }, VAULT),
    ).toBe('liquidation');
    expect(classOf({ dir: 'Close Long', liquidation: { liquidatedUser: OTHER, method: 'backstop' } }, VAULT)).toBe(
      'adl',
    );
    expect(classOf({ dir: 'Open Long', liquidation: { liquidatedUser: OTHER, method: 'market' } }, VAULT)).toBe('open');
  });

  it('falls back on closedPnl for an unknown dir', () => {
    expect(classOf({ dir: 'Something New', closedPnl: '0' }, VAULT)).toBe('open');
    expect(classOf({ dir: 'Something New', closedPnl: '-3' }, VAULT)).toBe('close');
  });
});

describe('dexOf, isTwapFill', () => {
  it('reads the HIP-3 prefix and the TWAP markers', () => {
    expect(dexOf('BTC')).toBeNull();
    expect(dexOf('xyz:XYZ100')).toBe('xyz');
    expect(isTwapFill({ hash: '0x' + '00'.repeat(32) })).toBe(true);
    expect(isTwapFill({ twapId: 12, hash: '0x' + 'ab'.repeat(32) })).toBe(true);
    expect(isTwapFill({ twapId: null, hash: '0x' + 'ab'.repeat(32) })).toBe(false);
  });
});

describe('groupFills', () => {
  it('folds a 40-fill close in one block into one trade with summed figures', () => {
    const fills = Array.from({ length: 40 }, () =>
      fill({ time: T0, px: '50000', sz: '1', closedPnl: '10', fee: '0.5' }),
    );
    const groups = groupFills(fills, VAULT);
    expect(groups).toHaveLength(1);
    const t = tradeOf(groups[0], VAULT);
    expect(t.fills).toBe(40);
    expect(t.sz).toBe(40);
    expect(t.notionalUsd).toBe(2_000_000);
    expect(t.avgPx).toBe(50_000);
    expect(t.closedPnl).toBe(400);
    expect(t.feeUsd).toBe(20);
    expect(t.class).toBe('close');
    expect(t.hash).toBe(fills[0].hash);
    expect(t.firstTid).toBe(fills[0].tid);
  });

  it('keeps fills within the gap together and splits at a longer pause', () => {
    const gap = TRADE_GAP_S * 1000;
    const fills = [
      fill({ time: T0 }),
      fill({ time: T0 + 20_000 }),
      fill({ time: T0 + 20_000 + gap }),
      fill({ time: T0 + 20_000 + gap + gap + 1 }),
    ];
    const groups = groupFills(fills, VAULT);
    expect(groups.map((g) => g.length)).toEqual([3, 1]);
  });

  it('closes a burst after the span cap even when every gap is short', () => {
    const step = 30_000;
    const n = (TRADE_SPAN_MAX_S * 1000) / step + 3;
    const fills = Array.from({ length: n }, (_, i) => fill({ time: T0 + i * step }));
    const groups = groupFills(fills, VAULT);
    expect(groups).toHaveLength(2);
    expect(groups[0]).toHaveLength(TRADE_SPAN_MAX_S / 30 + 1);
  });

  it('folds every slice of one TWAP into one trade, past the span cap, by twapId or by the zero hash', () => {
    const step = 30_000;
    const n = (TRADE_SPAN_MAX_S * 1000) / step + 10;
    const zero = '0x' + '00'.repeat(32);
    const byHash = Array.from({ length: n }, (_, i) => fill({ time: T0 + i * step, hash: zero }));
    const groups = groupFills(byHash, VAULT);
    expect(groups).toHaveLength(1);
    const t = tradeOf(groups[0], VAULT);
    expect(t.twap).toBe(true);
    expect(t.hash).toBeNull();
    expect(t.fills).toBe(n);
    // Two TWAPs running at once on the same coin and side are two trades; a pause over the gap ends one.
    const byId = [
      ...Array.from({ length: 5 }, (_, i) => fill({ time: T0 + i * step, twapId: 1 })),
      ...Array.from({ length: 5 }, (_, i) => fill({ time: T0 + 10_000 + i * step, twapId: 2 })),
      fill({ time: T0 + 5 * step + TRADE_GAP_S * 1000 + 1, twapId: 1 }),
    ];
    expect(groupFills(byId, VAULT).map((g) => g.length)).toEqual([5, 5, 1]);
  });

  it('separates coins, sides and classes, and sorts out-of-order input', () => {
    const fills = [
      fill({ time: T0 + 5000, coin: 'ETH', side: 'B', dir: 'Open Long' }),
      fill({ time: T0, coin: 'BTC', side: 'A', dir: 'Close Long' }),
      fill({ time: T0 + 1000, coin: 'BTC', side: 'A', dir: 'Long > Short' }),
      fill({ time: T0 + 2000, coin: 'BTC', side: 'A', dir: 'Close Long' }),
    ];
    const groups = groupFills(fills, VAULT);
    expect(groups.map((g) => g.map((f) => f.dir))).toEqual([
      ['Close Long', 'Close Long'],
      ['Long > Short'],
      ['Open Long'],
    ]);
    expect(groups[0][0].time).toBe(T0);
  });

  it('continuesBurst refuses an earlier fill', () => {
    expect(continuesBurst({ time: T0 - 1 }, T0, T0)).toBe(false);
    expect(continuesBurst({ time: T0 + 1000 }, T0, T0)).toBe(true);
  });
});

describe('tradeOf', () => {
  it('a flip keeps the closed leg PnL; an open has none', () => {
    const flip = tradeOf([fill({ time: T0, dir: 'Long > Short', side: 'A', closedPnl: '-1480' })], VAULT);
    expect(flip.class).toBe('flip');
    expect(flip.closedPnl).toBe(-1480);
    const open = tradeOf([fill({ time: T0, dir: 'Open Short', closedPnl: '0' })], VAULT);
    expect(open.closedPnl).toBeNull();
  });

  it('marks a liquidated vault and a backstop fill, never keeping the counterparty', () => {
    const liq = tradeOf(
      [
        fill({
          time: T0,
          dir: 'Close Long',
          closedPnl: '-6120',
          liquidation: { liquidatedUser: VAULT, markPx: '85980', method: 'market' },
        }),
      ],
      VAULT,
    );
    expect(liq.class).toBe('liquidation');
    expect(liq.liquidation).toEqual({ vaultLiquidated: true, method: 'market' });
    expect(JSON.stringify(liq)).not.toContain('liquidatedUser');
    const adl = tradeOf(
      [
        fill({
          time: T0,
          dir: 'Auto-Deleveraging',
          closedPnl: '12',
          liquidation: { liquidatedUser: OTHER, method: 'backstop' },
        }),
      ],
      VAULT,
    );
    expect(adl.class).toBe('adl');
    expect(adl.liquidation).toEqual({ vaultLiquidated: false, method: 'backstop' });
    expect(adl.closedPnl).toBe(12);
  });

  it('reads the dex prefix and counts non-USDC fees apart', () => {
    const t = tradeOf(
      [
        fill({ time: T0, coin: 'xyz:XYZ100', fee: '2', feeToken: 'USDH' }),
        fill({ time: T0, coin: 'xyz:XYZ100', fee: '1' }),
      ],
      VAULT,
    );
    expect(t.dex).toBe('xyz');
    expect(t.feeUsd).toBe(1);
    expect(t.feeOther).toBe(1);
  });
});

describe('isLargeTrade', () => {
  const t = (notionalUsd: number, vaultLiquidated = false) => ({
    notionalUsd,
    liquidation: vaultLiquidated ? { vaultLiquidated, method: null } : null,
  });

  it('applies max(floor, fraction × TVL)', () => {
    expect(isLargeTrade(t(BIG_TRADE_MIN_USD), 100_000)).toBe(true);
    expect(isLargeTrade(t(BIG_TRADE_MIN_USD - 1), 100_000)).toBe(false);
    const tvl = 5_000_000;
    expect(isLargeTrade(t(BIG_TRADE_MIN_FRACTION * tvl), tvl)).toBe(true);
    expect(isLargeTrade(t(BIG_TRADE_MIN_FRACTION * tvl - 1), tvl)).toBe(false);
  });

  it('uses the floor alone without a TVL, and always keeps a liquidated vault', () => {
    expect(isLargeTrade(t(BIG_TRADE_MIN_USD), null)).toBe(true);
    expect(isLargeTrade(t(400), 20_000)).toBe(false);
    expect(isLargeTrade(t(400, true), 20_000)).toBe(true);
    expect(tradeFraction(400, 20_000)).toBe(0.02);
    expect(tradeFraction(400, null)).toBeNull();
  });
});
