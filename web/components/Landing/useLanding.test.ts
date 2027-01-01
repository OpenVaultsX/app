import { describe, expect, it } from 'vitest';

import type { VaultStats } from '@/lib/vaults/stats';

import { platformFigures } from './useLanding';

const vault = (tvl: number, pnlMonth: number | null) => ({ tvl, pnlMonth }) as VaultStats;

describe('platformFigures', () => {
  it('adds up the money in the vaults and what the ones with a month of record made', () => {
    expect(platformFigures([vault(100, 5), vault(50, null), vault(10, -2)], true)).toEqual({
      tvl: 160,
      count: 3,
      earned: 3,
    });
  });

  it('shows nothing until the list is known, and no earnings without a month of record', () => {
    expect(platformFigures([vault(100, 5)], false)).toEqual({ tvl: null, count: null, earned: null });
    expect(platformFigures([vault(100, null)], true).earned).toBeNull();
  });
});
