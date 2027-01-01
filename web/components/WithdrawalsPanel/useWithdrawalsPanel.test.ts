import { describe, expect, it } from 'vitest';

import type { WithdrawalRow } from '@/lib/hooks/useWithdrawals';
import { WITHDRAWAL_GRACE_S } from '@/lib/vaults/math';

import { withdrawalRows } from './useWithdrawalsPanel';

const ME = '0x1111111111111111111111111111111111111111';
const OTHER = '0x2222222222222222222222222222222222222222';
const row = (id: number, owner: string, paid: boolean, requestedAt = 0): WithdrawalRow => ({
  id: BigInt(id),
  owner: owner as WithdrawalRow['owner'],
  requestedAt,
  requestedBlock: 0n,
  paid,
  shares: 1n,
  paidShares: paid ? 1n : 0n,
  paidAssets: 0n,
  unpaid: paid ? 0n : 1n,
});
// Newest first, as useWithdrawals returns them.
const rows = [row(4, OTHER, false, 100), row(3, ME, true), row(2, OTHER, true), row(1, ME, false, 0)];
const base = { rows, user: ME as WithdrawalRow['owner'], now: WITHDRAWAL_GRACE_S, stopped: false };

describe('withdrawalRows', () => {
  it('lists every unpaid withdrawal, then the wallet’s own paid ones, with the unpaid ones ahead of each', () => {
    const items = withdrawalRows({ ...base, stateOf: () => 'transit' });
    expect(items.map((i) => [i.row.id, i.isMine, i.ahead, i.state])).toEqual([
      [4n, false, 1, 'transit'],
      [1n, true, 0, 'transit'],
      [3n, true, 1, 'paid'],
    ]);
    expect(items.map((i) => i.overdue)).toEqual([false, true, false]);
  });

  it('gives the gas finish to the oldest unpaid only, and states a stopped vault instead of a payment', () => {
    const gas = withdrawalRows({ ...base, stateOf: () => 'gas' });
    expect(gas.map((i) => i.finish)).toEqual([false, true, false]);
    const stopped = withdrawalRows({ ...base, stopped: true, stateOf: () => 'gas' });
    expect(stopped.map((i) => [i.state, i.finish])).toEqual([
      ['stopped', false],
      ['stopped', false],
      ['paid', false],
    ]);
  });
});
