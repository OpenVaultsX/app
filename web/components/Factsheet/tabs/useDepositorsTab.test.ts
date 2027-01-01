import { describe, expect, it } from 'vitest';

import { topHolders } from './useDepositorsTab';

describe('topHolders', () => {
  it('puts the leader first, the ten largest depositors next and the platform’s fee shares last', () => {
    const holders = [
      ...Array.from({ length: 12 }, (_, i) => ({ role: 'depositor' as const, id: `d${i}` })),
      { role: 'platform' as const, id: 'fees' },
      { role: 'leader' as const, id: 'leader' },
    ];
    expect(topHolders(holders).map((h) => h.id)).toEqual([
      'leader',
      ...Array.from({ length: 10 }, (_, i) => `d${i}`),
      'fees',
    ]);
  });
});
