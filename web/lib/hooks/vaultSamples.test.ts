import {
  ContractFunctionExecutionError,
  ContractFunctionZeroDataError,
  multicall3Abi,
  RpcRequestError,
  type Address,
} from 'viem';
import { describe, expect, it, vi } from 'vitest';

import { openVaultAbi } from '@/lib/contracts';

import { isMissingMulticall, readSample, samplePrices, type SampleClient } from './vaultSamples';

const VAULT: Address = '0x08AB489C878Cc3F12E52953FFde61A298359D998';
const MULTICALL3: Address = '0xcA11bde05977b3631167028862bE2a173976CA11';

/** What viem throws when Multicall3 has no code at the block: `aggregate3` answered with `0x`. */
const noMulticall = () =>
  new ContractFunctionExecutionError(new ContractFunctionZeroDataError({ functionName: 'aggregate3' }), {
    abi: multicall3Abi,
    functionName: 'aggregate3',
    args: [[]],
    contractAddress: MULTICALL3,
  });

const rateLimited = () =>
  new ContractFunctionExecutionError(
    new RpcRequestError({
      body: {},
      url: 'http://rpc',
      error: { code: -32005, message: 'rate limited' },
    }),
    { abi: multicall3Abi, functionName: 'aggregate3', args: [[]] },
  );

/**
 * A chain whose Multicall3 appears at block `multicallFrom` (after the vault was created): the vault's own reads work
 * at every block. Prices climb one cent a block from 1.00; 12-second blocks.
 */
function chainWithLateMulticall(multicallFrom: bigint) {
  const price = (block: bigint) => 10n ** 18n + block * 10n ** 16n;
  const client = {
    multicall: vi.fn(async ({ blockNumber }: { blockNumber?: bigint }) => {
      const block = blockNumber ?? 0n;
      if (block < multicallFrom) throw noMulticall();
      return [price(block), 1000n * 10n ** 18n, 1000n * 10n ** 6n];
    }),
    readContract: vi.fn(async ({ functionName, blockNumber }: { functionName: string; blockNumber?: bigint }) => {
      const block = blockNumber ?? 0n;
      if (functionName === 'sharePrice') return price(block);
      if (functionName === 'totalSupply') return 1000n * 10n ** 18n;
      return 1000n * 10n ** 6n;
    }),
    getBlock: vi.fn(async ({ blockNumber }: { blockNumber?: bigint }) => ({
      number: blockNumber ?? 0n,
      timestamp: 1_700_000_000n + (blockNumber ?? 0n) * 12n,
    })),
  };
  return client as unknown as SampleClient & typeof client;
}

describe('isMissingMulticall', () => {
  it('recognises Multicall3 answering with no data, and nothing else', () => {
    expect(isMissingMulticall(noMulticall())).toBe(true);
    expect(isMissingMulticall(rateLimited())).toBe(false);
    // The vault itself returning no data (an inner call) is not a missing Multicall3.
    expect(
      isMissingMulticall(
        new ContractFunctionExecutionError(new ContractFunctionZeroDataError({ functionName: 'sharePrice' }), {
          abi: openVaultAbi,
          functionName: 'sharePrice',
          args: [],
        }),
      ),
    ).toBe(false);
    expect(isMissingMulticall(new Error('boom'))).toBe(false);
  });
});

describe('readSample', () => {
  it('reads through Multicall3 where it has code', async () => {
    const client = chainWithLateMulticall(0n);
    await expect(readSample(client, VAULT, 10n)).resolves.toEqual([
      10n ** 18n + 10n * 10n ** 16n,
      1000n * 10n ** 18n,
      1000n * 10n ** 6n,
    ]);
    expect(client.multicall).toHaveBeenCalledTimes(1);
    expect(client.readContract).not.toHaveBeenCalled();
  });

  it('falls back to the three direct reads at a block before Multicall3 existed', async () => {
    const client = chainWithLateMulticall(1_000n);
    await expect(readSample(client, VAULT, 10n)).resolves.toEqual([
      10n ** 18n + 10n * 10n ** 16n,
      1000n * 10n ** 18n,
      1000n * 10n ** 6n,
    ]);
    expect(client.readContract).toHaveBeenCalledTimes(3);
    expect(client.readContract.mock.calls.map(([args]) => args.functionName)).toEqual([
      'sharePrice',
      'totalSupply',
      'netAssets',
    ]);
    expect(client.readContract.mock.calls.every(([args]) => args.blockNumber === 10n)).toBe(true);
  });

  it('does not retry on other failures (a rate-limited public RPC stays a failed sample)', async () => {
    const client = chainWithLateMulticall(0n);
    client.multicall.mockRejectedValueOnce(rateLimited());
    await expect(readSample(client, VAULT, 10n)).rejects.toThrow(/rate limited/);
    expect(client.readContract).not.toHaveBeenCalled();
  });
});

describe('samplePrices', () => {
  it('gives every sample on a chain whose Multicall3 came after the vault, none counted failed', async () => {
    const client = chainWithLateMulticall(1_400n);
    const sampled = await samplePrices(client, VAULT, 64n, 1_435n, 24);
    expect(sampled.asked).toBe(24);
    expect(sampled.failed).toBe(0);
    expect(sampled.points).toHaveLength(24);
    expect(sampled.points[0]).toMatchObject({ sharePrice: 1.64, time: 1_700_000_000 + 64 * 12 });
    expect(sampled.points.at(-1)).toMatchObject({ sharePrice: 15.35, time: 1_700_000_000 + 1_435 * 12 });
    // Only the last sample (block 1435) found Multicall3; the other 23 went through direct reads.
    expect(client.readContract).toHaveBeenCalledTimes(23 * 3);
  });

  it('still counts samples that failed for other reasons and throws when all did', async () => {
    const client = chainWithLateMulticall(0n);
    client.multicall.mockRejectedValue(rateLimited());
    await expect(samplePrices(client, VAULT, 0n, 100n, 5)).rejects.toThrow(/all 5 samples failed/);
  });
});
