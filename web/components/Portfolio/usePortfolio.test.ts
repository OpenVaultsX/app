import { describe, expect, it } from 'vitest';

import type { Holding } from '@/lib/hooks/useVaultStats';
import type { VaultStats } from '@/lib/vaults/stats';

import { lockAt, portfolioTotals } from './usePortfolio';

const holding = (address: string, value: number, result: [number, number] | null, mode = 'public') =>
  ({
    vault: { address, mode } as VaultStats,
    value,
    result: result && { putIn: result[0], earned: result[1] },
  }) as Holding;

describe('lockAt', () => {
  it('gives the time left and the share of the lockup served while it runs', () => {
    expect(lockAt(1_300, 1_000, 1_200)).toEqual({ left: 300, served: 0.75 });
    expect(lockAt(1_300, 1_000, 0)).toEqual({ left: 300, served: 0 });
  });

  it('is over at the moment the lockup ends', () => {
    expect(lockAt(1_000, 1_000, 1_200)).toBeNull();
  });
});

describe('portfolioTotals', () => {
  const rows = [
    holding('0xa', 600, [1_000, -400]),
    holding('0xb', 300, null),
    holding('0xc', 100, [50, 50], 'hyperliquid'),
  ];

  it('adds the result over what was put in, only where a result is known', () => {
    expect(portfolioTotals(rows, () => false)).toMatchObject({ total: 1_000, known: 2, putIn: 1_050, earned: -350 });
  });

  it('counts as withdrawable now only our vaults out of their lockup', () => {
    expect(portfolioTotals(rows, () => false).withdrawable).toBe(900);
    expect(portfolioTotals(rows, (vault) => vault.address === '0xa').withdrawable).toBe(300);
  });
});
