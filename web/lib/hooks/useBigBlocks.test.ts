import { describe, expect, it, vi } from 'vitest';
import { InvalidParamsRpcError, UserRejectedRequestError, type Address } from 'viem';

import { isBigBlocksRefused, setBigBlocks } from './useBigBlocks';

const wallet = vi.hoisted(() => ({ says: null as unknown }));
vi.mock('wagmi/actions', () => ({ getPublicClient: vi.fn(), signTypedData: () => Promise.reject(wallet.says) }));
vi.mock('@/lib/hyperliquid/clients', () => ({
  getInfoClient: () => ({ preTransferCheck: async () => ({ userExists: true }) }),
}));

const ME: Address = '0x1111111111111111111111111111111111111111';
const refusal = async (says: Error) => {
  wallet.says = says;
  return setBigBlocks({} as never, ME, true).catch((cause: unknown) => cause);
};

describe('setBigBlocks', () => {
  it('knows a wallet that signs only for the network it is on', async () => {
    for (const text of [
      'Provided chainId "1337" must match the active chainId "999"', // MetaMask
      'chainId should be same as current chainId', // Rabby
    ]) {
      expect(isBigBlocksRefused(await refusal(new InvalidParamsRpcError(new Error(text))))).toBe(true);
    }
  });

  it('passes on what the wallet said otherwise, so a declined signature stays one', async () => {
    const declined = new UserRejectedRequestError(new Error('User denied message signature.'));
    expect(await refusal(declined)).toBe(declined);
  });
});
