import { describe, expect, it, vi } from 'vitest';

import { amountChecks } from './useWrapperPanel';

// The view model's hooks are not called here; this keeps the page's routing out of the test.
vi.mock('@/components/VaultBits/VaultBits', () => ({ useDepositReason: () => () => '' }));

const base = {
  amount: '',
  feeBps: 100,
  account: { equity: 100_000_000n, lockedUntil: 0 },
  activeSide: 'deposit' as const,
  usdcBalance: 50_000_000n,
  vaultFlat: false,
  now: 1_000,
};

describe('amountChecks', () => {
  it('asks a first deposit for the account minimum, and a later one for $5 in the vault after the fee', () => {
    expect(amountChecks({ ...base, account: null, amount: '9' }).tooSmall).toBe(true);
    expect(amountChecks({ ...base, account: null, amount: '10' }).tooSmall).toBe(false);
    const later = amountChecks({ ...base, amount: '5' });
    expect(later.fee).toBe(50_000n);
    expect(later.laterTooSmall).toBe(true);
    expect(amountChecks({ ...base, amount: '5.06' }).laterTooSmall).toBe(false);
    expect(later.max).toBe(base.usdcBalance);
  });

  it('withdraws the whole equity only from a flat vault; a part leaves at least $5.50', () => {
    const side = { ...base, activeSide: 'withdraw' as const };
    expect(amountChecks({ ...side, amount: '100' }).wholeWhileTrading).toBe(true);
    expect(amountChecks({ ...side, amount: '100', vaultFlat: true }).wholeWhileTrading).toBe(false);
    expect(amountChecks({ ...side, amount: '95' }).leavesTooLittle).toBe(true);
    expect(amountChecks({ ...side, amount: '94.5' }).leavesTooLittle).toBe(false);
    expect(amountChecks(side).max).toBe(94_500_000n);
    expect(amountChecks({ ...side, vaultFlat: true }).max).toBe(100_000_000n);
  });

  it('counts the lock down from the account’s unlock time', () => {
    expect(amountChecks({ ...base, account: { equity: 0n, lockedUntil: 1_600 } }).lockLeft).toBe(600);
    expect(amountChecks({ ...base, account: { equity: 0n, lockedUntil: 900 } }).lockLeft).toBe(0);
  });
});
