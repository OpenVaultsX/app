import { describe, expect, it } from 'vitest';

import { SMALL_BLOCK_GAS } from '@/lib/config/constants';
import { EXPOSURE_MIN_X, EXPOSURE_NONE_X } from '@/lib/types/vault';

import { creationGas, exposureLevel, SMALL_BLOCK_MARKETS } from './formMath';

describe('creation gas', () => {
  it('fits a small block with a short list and needs a big block with a long one', () => {
    expect(creationGas(1).bigBlock).toBe(false);
    expect(creationGas(30).bigBlock).toBe(false);
    expect(creationGas(60).bigBlock).toBe(true);
  });

  it('switches exactly where the sent limit passes a small block', () => {
    const first = Array.from({ length: 200 }, (_, n) => n).find((n) => creationGas(n).bigBlock) ?? -1;
    expect(creationGas(first).limit).toBeGreaterThan(SMALL_BLOCK_GAS);
    expect(creationGas(first - 1).limit).toBeLessThanOrEqual(SMALL_BLOCK_GAS);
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

describe('small-block market limit', () => {
  it('is the last count that fits a small block', () => {
    expect(creationGas(SMALL_BLOCK_MARKETS).bigBlock).toBe(false);
    expect(creationGas(SMALL_BLOCK_MARKETS + 1).bigBlock).toBe(true);
  });
});
