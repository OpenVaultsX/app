import { describe, expect, it } from 'vitest';

import { sortHolders } from './useStudioDepositors';

const row = (role: 'leader' | 'depositor' | 'platform', value: number, since = 0) => ({
  role,
  value,
  since,
  putIn: 0,
  result: 0,
});

describe('sortHolders', () => {
  it('keeps the leader first and the platform last whatever the order of the depositors', () => {
    const rows = [row('platform', 900), row('depositor', 10), row('leader', 1), row('depositor', 50)];
    expect(sortHolders(rows, { key: 'value', asc: false }).map((r) => [r.role, r.value])).toEqual([
      ['leader', 1],
      ['depositor', 50],
      ['depositor', 10],
      ['platform', 900],
    ]);
    expect(sortHolders(rows, { key: 'value', asc: true }).map((r) => r.value)).toEqual([1, 10, 50, 900]);
  });
});
