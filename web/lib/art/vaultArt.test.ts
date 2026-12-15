import { describe, expect, it } from 'vitest';

import { vaultArt } from './vaultArt';

const A = '0x00000000000000000000000000000000000000a1';
const B = '0x00000000000000000000000000000000000000b2';
const hue = (color: string) => Number(color.match(/hsl\((\d+)/)?.[1]);

describe('vaultArt', () => {
  it('draws the same picture for the same vault and a different one for another', () => {
    expect(vaultArt(A, 0.1)).toEqual(vaultArt(A, 0.1));
    expect(vaultArt(A, 0.1).smoke).not.toEqual(vaultArt(B, 0.1).smoke);
  });

  it('burns brighter the further the 30-day return is from flat, saturating at 30%', () => {
    expect(vaultArt(A, 0).intensity).toBe(0);
    expect(vaultArt(A, 0.15).intensity).toBeCloseTo(0.5);
    expect(vaultArt(A, -0.6).intensity).toBe(1);
  });

  it('uses green hues for gains, red for losses and steel when there is no history', () => {
    const gain = hue(vaultArt(A, 0.3).palette[2]);
    const loss = hue(vaultArt(A, -0.3).palette[2]);
    expect(gain).toBeGreaterThan(120);
    expect(gain).toBeLessThan(180);
    expect(loss > 320 || loss < 30).toBe(true);
    expect(hue(vaultArt(A, null).palette[2])).toBe(215);
  });
});
