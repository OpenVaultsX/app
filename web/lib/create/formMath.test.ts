import { describe, expect, it } from 'vitest';

import { SMALL_BLOCK_GAS } from '@/lib/config/constants';
import { creationGas as measured, factoryConstants } from '@/lib/contracts/generated/constants';
import { hip3Asset, spotAsset } from '@/lib/types/market';

import { creationGas, exposureLevel, perpRoom, readLimits, SMALL_BLOCK_PERPS } from './formMath';

/** So many markets of each kind, the HIP-3 perps spread evenly over so many dexes. */
const list = (perps: number, spot = 0, hip3 = 0, dexes = 1) => [
  ...Array.from({ length: perps }, (_, i) => i),
  ...Array.from({ length: spot }, (_, i) => spotAsset(i)),
  ...Array.from({ length: hip3 }, (_, i) => hip3Asset(1 + (i % dexes), Math.floor(i / dexes))),
];

/**
 * eth_estimateGas of createVault on the factory of 2026-12-26 (mainnet, measured 2026-12-29): perps, spot pairs, HIP-3
 * perps, gas; then their dexes. Kept for the record: the model is fitted to the simulator's figures for the factory
 * this build deploys (`measured.samples`), which cost more per vault and less per market than that one.
 */
export const MEASURED_EARLIER_FACTORY = [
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
export const MEASURED_EARLIER_FACTORY_FULL = [
  [1, 0, 0, 1_076_793],
  [25, 0, 0, 2_092_450],
  [29, 0, 0, 2_247_161],
  [0, 0, 38, 2_274_361, 3],
  [0, 0, 40, 2_329_710, 3],
] as const;

describe('creation gas', () => {
  it('stays a little over what the simulator measured for every list, a referral code included', () => {
    expect(measured.samples.length).toBeGreaterThan(10);
    for (const { perps, spots, hip3, dexes, referral, gas } of measured.samples) {
      const { limit } = creationGas(list(perps, spots, hip3, dexes || 1), referral);
      expect(limit).toBeGreaterThanOrEqual((BigInt(gas) * 13n) / 10n);
      const estimate = Number(limit) / 1.3;
      // The first creation with a code also writes the leader's referral binding, which later ones have: the model
      // takes that first cost, so a list with a code may sit further over a later sample.
      expect(estimate).toBeLessThan(gas * (referral ? 1.12 : 1.07));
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
  it('counts what is listed already, a spot pair as more than one perp', () => {
    expect(perpRoom([])).toBe(SMALL_BLOCK_PERPS);
    expect(perpRoom(list(25))).toBe(SMALL_BLOCK_PERPS - 25);
    const withSpots = perpRoom(list(10, 5));
    expect(withSpots).toBeLessThan(perpRoom(list(10)) - 5);
    expect(withSpots).toBeGreaterThan(perpRoom(list(10)) - 15);
    expect(perpRoom(list(SMALL_BLOCK_PERPS + 5))).toBe(0);
    // Filling the room exactly still fits; one more perp does not.
    const full = [...list(10, 5), ...list(10 + withSpots).slice(10)];
    expect(creationGas(full).bigBlock).toBe(false);
    expect(creationGas([...full, 999]).bigBlock).toBe(true);
  });
});

it('grades an exposure cap in four steps', () => {
  expect([1, 2, 3, 5, 10, 15, 20, 50].map(exposureLevel)).toEqual([1, 1, 2, 2, 3, 3, 4, 4]);
});

it('falls back to the factory’s hard caps before its limits are read', () => {
  const limit = readLimits(undefined);
  expect(limit.performance).toBe(Number(factoryConstants.MAX_PERFORMANCE_FEE_BPS) / 100);
  expect(limit.entry).toBe(Number(factoryConstants.MAX_ENTRY_FEE_BPS) / 100);
  expect(limit.close).toBe(Number(factoryConstants.MAX_CLOSE_FEE_BPS) / 100);
  expect(limit.band).toBe(Number(factoryConstants.MAX_PRICE_BAND_BPS) / 100);
});
