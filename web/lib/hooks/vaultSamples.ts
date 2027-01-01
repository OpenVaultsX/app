import {
  ContractFunctionExecutionError,
  ContractFunctionZeroDataError,
  formatUnits,
  type Address,
  type PublicClient,
} from 'viem';

import { OpenVault } from '@/lib/contracts';
import { cumulativeEarned } from '@/lib/math/pnl';
import type { HistoryPoint } from '@/lib/math/series';
import { PRICE_DECIMALS, SHARE_DECIMALS, USDC_DECIMALS } from '@/lib/utils/format';

/** The reads a share-price sampling needs; a PublicClient has them (tests pass a stub). */
export type SampleClient = Pick<PublicClient, 'multicall' | 'readContract' | 'getBlock'>;

export type Sampled = { points: HistoryPoint[]; asked: number; failed: number };

/**
 * Share price, supply and NAV at `samples` evenly spaced blocks from creation, one Multicall3 call per block. Failed
 * blocks are counted, not hidden; when every block failed the read throws, so react-query retries and keeps the last
 * good answer instead of showing an empty history.
 */
export async function samplePrices(
  client: SampleClient,
  vault: Address,
  from: bigint,
  to: bigint,
  samples: number,
): Promise<Sampled> {
  const span = to - from;
  const count = BigInt(Math.max(2, Math.min(samples, Number(span) + 1)));
  const blocks = [
    ...new Set(Array.from({ length: Number(count) }, (_, i) => from + (span * BigInt(i)) / (count - 1n))),
  ];

  const [values, times] = await Promise.all([
    Promise.allSettled(blocks.map((block) => readSample(client, vault, block))),
    sampleTimes(client, blocks),
  ]);

  let failed = 0;
  const rows = blocks.flatMap((block, i) => {
    const value = values[i];
    const time = times.get(block);
    if (value.status !== 'fulfilled' || time === undefined) {
      failed++;
      return [];
    }
    const [price, supply, nav] = value.value;
    if (price === 0n) return [];
    return [
      {
        time,
        sharePrice: Number(formatUnits(price, PRICE_DECIMALS)),
        supply: Number(formatUnits(supply, SHARE_DECIMALS)),
        nav: Number(formatUnits(nav, USDC_DECIMALS)),
      },
    ];
  });
  if (failed === blocks.length) throw new Error(`share price history: all ${failed} samples failed`);
  return { points: cumulativeEarned(rows), asked: blocks.length, failed };
}

/**
 * One block's [sharePrice, totalSupply, netAssets]: a Multicall3 call, or the three reads on their own where Multicall3
 * has no code at that block. On the devnet Multicall3 is set with `anvil_setCode` after the demo's month was replayed,
 * so every sample before that returned no data; the same happens on any chain to vaults older than its Multicall3.
 */
export async function readSample(
  client: SampleClient,
  vault: Address,
  blockNumber: bigint,
): Promise<readonly [bigint, bigint, bigint]> {
  const contract = { address: vault } as const;
  const price = { ...contract, abi: OpenVault.sharePrice, functionName: 'sharePrice' } as const;
  const supply = { ...contract, abi: OpenVault.totalSupply, functionName: 'totalSupply' } as const;
  const nav = { ...contract, abi: OpenVault.netAssets, functionName: 'netAssets' } as const;
  try {
    return await client.multicall({ contracts: [price, supply, nav], allowFailure: false, blockNumber });
  } catch (error) {
    if (!isMissingMulticall(error)) throw error;
    return Promise.all([
      client.readContract({ ...price, blockNumber }),
      client.readContract({ ...supply, blockNumber }),
      client.readContract({ ...nav, blockNumber }),
    ]);
  }
}

/** The Multicall3 contract itself (`aggregate3`) answered with no data: there is no code at its address at that block. */
export function isMissingMulticall(error: unknown): boolean {
  return (
    error instanceof ContractFunctionExecutionError &&
    error.functionName === 'aggregate3' &&
    error.walk((e) => e instanceof ContractFunctionZeroDataError) !== null
  );
}

/** Block times of the sample blocks, each on its own: a refused header fails that sample only. */
async function sampleTimes(client: SampleClient, blocks: bigint[]): Promise<Map<bigint, number>> {
  const headers = await Promise.allSettled(blocks.map((blockNumber) => client.getBlock({ blockNumber })));
  return new Map(
    headers.flatMap((h) => (h.status === 'fulfilled' ? [[h.value.number, Number(h.value.timestamp)] as const] : [])),
  );
}
