import { describe, expect, it } from 'vitest';

import { hip3Asset, hip3DexOf, isHip3Asset, isMainPerpAsset, isPerpAsset, marketLabel, spotAsset } from './market';

describe('order asset ids', () => {
  it('follows OpenVaultBase: perps, 10000 + spot index, 100000 + dex × 10000 + index', () => {
    expect(spotAsset(107)).toBe(10_107);
    expect(hip3Asset(2, 5)).toBe(120_005);
    expect(hip3DexOf(120_005)).toBe(2);
    expect([3, 10_107, 120_005].map(isPerpAsset)).toEqual([true, false, true]);
    expect([3, 10_107, 120_005].map(isMainPerpAsset)).toEqual([true, false, false]);
    expect([3, 10_107, 120_005].map(isHip3Asset)).toEqual([false, false, true]);
  });

  it('names a market by its id, "#id" until the list has it', () => {
    const markets = [{ asset: 0, label: 'BTC-PERP' }];
    expect(marketLabel(markets, 0)).toBe('BTC-PERP');
    expect(marketLabel(markets, 7)).toBe('#7');
    expect(marketLabel(undefined, 7)).toBe('#7');
  });
});
