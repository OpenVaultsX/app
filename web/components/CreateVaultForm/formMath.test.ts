import { describe, expect, it } from 'vitest';

import { SMALL_BLOCK_GAS } from '@/lib/config/constants';
import { hip3Asset, spotAsset } from '@/lib/types/market';
import { EXPOSURE_MIN_X, EXPOSURE_NONE_X } from '@/lib/types/vault';

import { creationGas, exposureLevel, perpRoom, SMALL_BLOCK_PERPS } from './formMath';

/** So many markets of each kind, the HIP-3 perps spread evenly over so many dexes. */
const list = (perps: number, spot = 0, hip3 = 0, dexes = 1) => [
  ...Array.from({ length: perps }, (_, i) => i),
  ...Array.from({ length: spot }, (_, i) => spotAsset(i)),
  ...Array.from({ length: hip3 }, (_, i) => hip3Asset(1 + (i % dexes), Math.floor(i / dexes))),
];

/** eth_estimateGas of createVault on mainnet, 2026-12-29: perps, spot pairs, HIP-3 perps, gas; then their dexes. */
const MEASURED = [
  [1, 0, 0, 1_029_989],
  [10, 0, 0, 1_420_725],
  [25, 0, 0, 2_045_646],
  [35, 0, 0, 2_455_020],
  [60, 0, 0, 3_490_651],
  [177, 0, 0, 8_423_535],
  [0, 5, 0, 1_443_957],
  [0, 15, 0, 2_314_229],
  [0, 0, 30, 1_934_353],
  [10, 5, 0, 1_852_835],
  [35, 15, 0, 3_780_418],
  [10, 0, 10, 1_744_644],
  [0, 0, 40, 2_233_625],
  [0, 0, 40, 2_282_908, 3],
] as const;

/** The same with a name of 48 bytes and every rule of the vault set. */
const MEASURED_FULL = [
  [1, 0, 0, 1_076_793],
  [25, 0, 0, 2_092_450],
  [29, 0, 0, 2_247_161],
  [0, 0, 38, 2_274_361, 3],
  [0, 0, 40, 2_329_710, 3],
] as const;

describe('creation gas', () => {
  it('stays a little over what the factory was measured to need', () => {
    for (const [perps, spot, hip3, gas, dexes] of [...MEASURED, ...MEASURED_FULL]) {
      const estimate = Number(creationGas(list(perps, spot, hip3, dexes)).limit) / 1.3;
      expect(estimate).toBeGreaterThan(gas);
      expect(estimate).toBeLessThan(gas * 1.07);
    }
  });

  it('needs a big block exactly from where the sent limit passes a small one', () => {
    expect(creationGas(list(SMALL_BLOCK_PERPS)).limit).toBeLessThanOrEqual(SMALL_BLOCK_GAS);
    expect(creationGas(list(SMALL_BLOCK_PERPS)).bigBlock).toBe(false);
    expect(creationGas(list(SMALL_BLOCK_PERPS + 1)).bigBlock).toBe(true);
    // The 35 perps the site used to offer never fitted.
    expect(creationGas(list(35)).bigBlock).toBe(true);
  });
});

describe('room for more perps', () => {
  it('counts what is listed already, a spot pair as two', () => {
    expect(perpRoom([])).toBe(29);
    expect(perpRoom(list(25))).toBe(4);
    expect(perpRoom(list(10, 5))).toBe(9);
    expect(perpRoom(list(35))).toBe(0);
    expect(creationGas([...list(10, 5), ...list(19).slice(10)]).bigBlock).toBe(false);
  });
});

describe('exposure level', () => {
  it('reads the cap as a risk level, no cap as the highest', () => {
    expect(EXPOSURE_MIN_X).toBe(1);
    expect(EXPOSURE_NONE_X).toBe(50);
    expect(exposureLevel(1)).toBe(1);
    expect(exposureLevel(3)).toBe(2);
    expect(exposureLevel(10)).toBe(3);
    expect(exposureLevel(20)).toBe(4);
    expect(exposureLevel(50)).toBe(4);
  });
});
