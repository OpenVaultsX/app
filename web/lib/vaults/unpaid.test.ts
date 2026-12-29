import { describe, expect, it, vi } from 'vitest';

import { gasState } from './leader';
import { addGasAndFinish, payState, walletCoversTopUp } from './unpaid';

const owed = { paid: false, cumAssets: 1_500_000_000n, cumPaid: 1_000_000_000n };

describe('payState', () => {
  it('is paid whatever else the vault holds', () => {
    expect(payState({ ...owed, paid: true, cash: 0n, gas: gasState(0) })).toBe('paid');
  });

  it('is covered once HyperEVM holds the USDC for it and the queue ahead of it', () => {
    expect(payState({ ...owed, cash: 500_000_000n, gas: gasState(0) })).toBe('covered');
    expect(payState({ ...owed, cash: 499_999_999n, gas: gasState(1) })).toBe('transit');
  });

  it('waits for gas when the account cannot pay one transfer (W10); unknown gas is not a shortage', () => {
    expect(payState({ ...owed, cash: 0n, gas: gasState(0) })).toBe('gas');
    expect(payState({ ...owed, cash: 0n, gas: gasState(0.00001) })).toBe('gas');
    expect(payState({ ...owed, cash: 0n, gas: gasState(0.00002) })).toBe('transit');
    expect(payState({ ...owed, cash: 0n, gas: gasState(null) })).toBe('transit');
  });
});

describe('walletCoversTopUp', () => {
  it('needs more HYPE than the top-up itself (the transaction has gas of its own), null before the read', () => {
    expect(walletCoversTopUp(undefined, 10n)).toBeNull();
    expect(walletCoversTopUp(10n, 10n)).toBe(false);
    expect(walletCoversTopUp(11n, 10n)).toBe(true);
  });
});

describe('addGasAndFinish', () => {
  const input = { id: 7n, markets: [0, 3], topUp: 10n ** 16n };

  it('processes the withdrawal only after the top-up is confirmed, with the markets it was given', async () => {
    const order: string[] = [];
    const fundCoreGas = vi.fn(async (value: bigint) => {
      order.push(`fund:${value}`);
      return { status: 'success' };
    });
    const processWithdrawal = vi.fn(async (id: bigint, markets: readonly number[]) => {
      order.push(`process:${id}:${markets.join(',')}`);
      return { status: 'success' };
    });
    await expect(addGasAndFinish({ fundCoreGas, processWithdrawal }, input)).resolves.toBe('done');
    expect(order).toEqual(['fund:10000000000000000', 'process:7:0,3']);
  });

  it('stops when the top-up fails or the wallet refuses it (a null receipt): nothing else is sent', async () => {
    const processWithdrawal = vi.fn(async () => ({}));
    await expect(addGasAndFinish({ fundCoreGas: async () => null, processWithdrawal }, input)).resolves.toBe('stopped');
    expect(processWithdrawal).not.toHaveBeenCalled();
  });

  it('reports a top-up that landed when the process call did not', async () => {
    await expect(
      addGasAndFinish({ fundCoreGas: async () => ({}), processWithdrawal: async () => null }, input),
    ).resolves.toBe('funded');
  });
});
