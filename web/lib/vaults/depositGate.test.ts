import { describe, expect, it } from 'vitest';
import type { Address } from 'viem';

import { HLP_VAULT, PROTOCOL_LEADER } from '@/lib/math/deposits';

import { depositStateOfDetails, DepositRefused, requireDepositOpen, type DetailsFlags } from './depositGate';

const LIQUIDATOR = '0x63c621a33714ec48660e32f2374895c8026a3a00' as Address;
const VAULT = '0x1000000000000000000000000000000000000001' as Address;
const LEADER = '0x1000000000000000000000000000000000000002';

const details = (over: Partial<DetailsFlags> = {}): DetailsFlags => ({
  leader: LEADER,
  relationship: { type: 'normal' },
  isClosed: false,
  allowDeposits: true,
  ...over,
});

const refusal = async (vault: Address, read: () => Promise<DetailsFlags | null>) => {
  try {
    await requireDepositOpen(vault, read);
  } catch (error) {
    return error as DepositRefused;
  }
  return null;
};

describe('the deposit gate', () => {
  it('lets an open vault through with a fresh read', async () => {
    let reads = 0;
    const verdict = await requireDepositOpen(VAULT, async () => {
      reads++;
      return details();
    });
    expect(verdict).toEqual({ state: 'open', reason: null });
    expect(reads).toBe(1);
  });

  it('refuses the Liquidator shape (protocol leader, allowDeposits true) before any transaction is built', async () => {
    const error = await refusal(LIQUIDATOR, async () => details({ leader: PROTOCOL_LEADER }));
    expect(error).toBeInstanceOf(DepositRefused);
    expect(error?.verdict).toEqual({ state: 'refused', reason: 'protocolLeader' });
  });

  it('refuses deposits-off, closed and child vaults', async () => {
    expect((await refusal(VAULT, async () => details({ allowDeposits: false })))?.verdict.reason).toBe('depositsOff');
    expect((await refusal(VAULT, async () => details({ isClosed: true })))?.verdict.state).toBe('closed');
    expect((await refusal(VAULT, async () => details({ relationship: { type: 'child' } })))?.verdict.reason).toBe(
      'child',
    );
  });

  it('refuses when the read fails or the vault is unknown: unknown is never sent as open', async () => {
    const failed = await refusal(VAULT, async () => {
      throw new Error('network');
    });
    expect(failed?.verdict).toEqual({ state: 'unknown', reason: 'unread' });
    const missing = await refusal(VAULT, async () => null);
    expect(missing?.verdict.state).toBe('unknown');
    expect(depositStateOfDetails(VAULT, undefined).state).toBe('unknown');
  });

  it('keeps HLP open', async () => {
    const verdict = await requireDepositOpen(HLP_VAULT as Address, async () =>
      details({ leader: PROTOCOL_LEADER, relationship: { type: 'parent' } }),
    );
    expect(verdict.state).toBe('open');
  });
});
