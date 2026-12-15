import { describe, expect, it } from 'vitest';

import type { OutsideItem } from './outside';
import { vaultSuspicion, type LedgerEntry } from './suspicion';

const VAULT = '0x00000000000000000000000000000000000000aa';
const HLP = '0xdfc24b077bc1425AD1DEA75bCB6f8158E10Df303';
const OTHER = '0x00000000000000000000000000000000000000bb';
const entry = (time: number, delta: LedgerEntry['delta']): LedgerEntry => ({ time, delta });
const run = (ledger: LedgerEntry[], outside: OutsideItem[] = [], trackedVaults: `0x${string}`[] = []) =>
  vaultSuspicion({ vault: VAULT, trackedVaults, ledger, outside });

describe('vaultSuspicion', () => {
  it('trading and the contract’s own transfers raise nothing', () => {
    const r = run([
      entry(1, { type: 'deposit', usdc: '1000' }),
      entry(2, { type: 'accountClassTransfer', usdc: '10', toPerp: false }),
      // Bridging back to HyperEVM goes to the USDC system address; moving between its own dexes goes to itself.
      entry(3, {
        type: 'send',
        user: VAULT,
        destination: '0x2000000000000000000000000000000000000000',
        usdcValue: '50',
      }),
      entry(4, { type: 'send', user: VAULT, destination: VAULT, usdcValue: '20' }),
      entry(5, { type: 'borrowLend', operation: 'withdraw', token: 'USDC', amount: '5' }),
      entry(6, { type: 'vaultWithdraw', vault: HLP }),
    ]);
    expect(r.level).toBe('none');
  });

  it('Earn and sub-accounts are suspicious, with the amount and the latest time', () => {
    const r = run([
      entry(10, { type: 'borrowLend', operation: 'supply', token: 'USDC', amount: '300' }),
      entry(20, { type: 'subAccountTransfer', usdc: '500', user: VAULT, destination: OTHER }),
      entry(30, { type: 'subAccountTransfer', usdc: '100', user: VAULT, destination: OTHER }),
    ]);
    expect(r.level).toBe('suspicious');
    expect(r.reasons.map((x) => [x.code, x.count, x.usd, x.lastAt])).toEqual([
      ['subAccount', 2, 600, 30],
      ['lending', 1, 300, 10],
    ]);
  });

  it('borrowing, creating a vault, deploy auctions and sending to another address are suspicious', () => {
    for (const delta of [
      { type: 'borrowLend', operation: 'borrow', token: 'USDC', amount: '1' },
      { type: 'vaultCreate', vault: OTHER, usdc: '100', fee: '0' },
      { type: 'deployGasAuction', token: 'USDC', amount: '200' },
      { type: 'spotTransfer', user: VAULT, destination: OTHER, usdcValue: '9', token: 'USDC', amount: '9' },
    ]) {
      expect(run([entry(1, delta)]).level, delta.type).toBe('suspicious');
    }
  });

  it('staking and a deposit into an untracked vault are unusual; a tracked one is fine', () => {
    expect(run([entry(1, { type: 'cStakingTransfer', token: 'HYPE', amount: '1', isDeposit: true })]).level).toBe(
      'unusual',
    );
    expect(run([entry(1, { type: 'vaultDeposit', vault: HLP, usdc: '100' })]).level).toBe('unusual');
    expect(run([entry(1, { type: 'vaultDeposit', vault: HLP, usdc: '100' })], [], [HLP]).level).toBe('none');
  });

  it('money outside the share price now counts even without history', () => {
    const sub: OutsideItem = { kind: 'sub', where: OTHER, usd: 50, recoverableUsd: 50, recover: null, stops: false };
    const r = run([], [sub]);
    expect(r.level).toBe('suspicious');
    expect(r.reasons[0]).toMatchObject({ code: 'subAccount', count: 0, usd: 50, lastAt: null });
  });
});
