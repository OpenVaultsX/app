'use client';

import { useQueries, useQuery } from '@tanstack/react-query';
import { formatUnits, parseEventLogs, zeroAddress, type Address, type PublicClient } from 'viem';
import { usePublicClient } from 'wagmi';

import { chain, deployment } from '@/lib/config/network';
import { openVaultAbi, vaultFactoryAbi } from '@/lib/contracts';
import { cumulativeEarned, type HistoryPoint } from '@/lib/performance/metrics';
import type { HolderEvent } from '@/lib/performance/mine';
import { PRICE_DECIMALS, SHARE_DECIMALS, USDC_DECIMALS } from '@/lib/utils/format';

/**
 * Share-price samples per history, the same for the vault page and the vault list so both share one cache entry. The
 * page's PnL, account value and return come from the account's `portfolio` (lib/vaults/providers); these samples only
 * draw the share-price line and the 24-hour change. Each sample is one Multicall3 eth_call (share price, supply, NAV
 * at that block) plus its block header: 24 × 2 = 48 calls, three JSON-RPC batches of at most 20 (lib/config/wagmi.ts),
 * where the old 120 × 3 reads + 120 headers hit the public RPC's `-32005 rate limited`.
 */
export const HISTORY_SAMPLES = 24;
const DEAD_ADDRESS = '0x000000000000000000000000000000000000dEaD';
const usd = (value: bigint) => Number(formatUnits(value, USDC_DECIMALS));

export type ActivityItem = {
  kind: 'seed' | 'deposit' | 'withdrawal' | 'paid' | 'emergency';
  time: number;
  account: Address;
  /** USDC, 6 decimals. */
  amount: bigint;
  txHash: string;
};

export type Depositor = { account: Address; shares: bigint };

export type VaultHistory = {
  points: HistoryPoint[];
  /** Share-price samples asked for and how many the RPC failed to answer (never dropped silently: the chart says so). */
  samples: { asked: number; failed: number };
  activity: ActivityItem[];
  depositors: Depositor[];
  /** Every holder's share moves and USDC in/out, for per-holder earnings. */
  holderEvents: HolderEvent[];
};

/**
 * A vault's history read straight from HyperEVM: share price, supply and NAV sampled at past blocks, plus its event
 * log (deposits, withdrawals, fees, share transfers). No indexer: on a chain whose RPC refuses historical state the
 * chart falls back to the prices recorded in events.
 */
export function useVaultHistory(vault: Address | undefined, samples = HISTORY_SAMPLES) {
  const client = usePublicClient({ chainId: chain.id });
  return useQuery({
    queryKey: ['vault-history', vault, samples],
    enabled: Boolean(vault && client && deployment?.factory),
    staleTime: 60_000,
    refetchInterval: 60_000,
    retry: 3,
    retryDelay: (attempt) => Math.min(30_000, 2_000 * 2 ** attempt),
    queryFn: () => readHistory(client as PublicClient, vault as Address, samples),
  });
}

/** Histories of several vaults at once, for the vault list. */
export function useVaultHistories(vaults: Address[], samples = HISTORY_SAMPLES) {
  const client = usePublicClient({ chainId: chain.id });
  return useQueries({
    queries: vaults.map((vault) => ({
      queryKey: ['vault-history', vault, samples],
      enabled: Boolean(client && deployment?.factory),
      staleTime: 60_000,
      refetchInterval: 60_000,
      retry: 3,
      retryDelay: (attempt: number) => Math.min(30_000, 2_000 * 2 ** attempt),
      queryFn: () => readHistory(client as PublicClient, vault, samples),
    })),
  });
}

async function readHistory(client: PublicClient, vault: Address, samples: number): Promise<VaultHistory> {
  const latest = await client.getBlockNumber();
  const created = await client.getContractEvents({
    address: deployment!.factory,
    abi: vaultFactoryAbi,
    eventName: 'VaultCreated',
    args: { vault },
    fromBlock: BigInt(deployment!.startBlock ?? 0),
    toBlock: latest,
  });
  const start = created[0]?.blockNumber ?? latest;

  const [sampled, logs] = await Promise.all([
    samplePrices(client, vault, start, latest, samples),
    client.getLogs({ address: vault, fromBlock: start, toBlock: latest }),
  ]);
  const events = parseEventLogs({ abi: openVaultAbi, logs });
  const times = await blockTimes(client, [...new Set(events.map((event) => event.blockNumber))]);

  const activity: ActivityItem[] = [];
  const holderEvents: HolderEvent[] = [];
  const balances = new Map<Address, bigint>();
  for (const event of events) {
    const time = times.get(event.blockNumber) ?? 0;
    const base = { time, txHash: event.transactionHash };
    switch (event.eventName) {
      case 'Deposited':
        activity.push({ ...base, kind: 'deposit', account: event.args.user, amount: event.args.assets });
        holderEvents.push({ time, kind: 'in', account: event.args.user, usd: usd(event.args.assets) });
        break;
      case 'Withdrawn':
        activity.push({ ...base, kind: 'withdrawal', account: event.args.user, amount: event.args.assets });
        // The amount is fixed when the withdrawal is made; it is the holder's from then on.
        holderEvents.push({ time, kind: 'out', account: event.args.user, usd: usd(event.args.assets) });
        break;
      case 'WithdrawalPaid':
        activity.push({ ...base, kind: 'paid', account: event.args.user, amount: event.args.assets });
        break;
      case 'EmergencyTriggered':
        activity.push({ ...base, kind: 'emergency', account: event.args.caller, amount: 0n });
        break;
      case 'Transfer': {
        const { from, to, value } = event.args;
        if (from !== zeroAddress) balances.set(from, (balances.get(from) ?? 0n) - value);
        if (to !== zeroAddress) balances.set(to, (balances.get(to) ?? 0n) + value);
        holderEvents.push({ time, kind: 'shares', from, to, shares: Number(formatUnits(value, SHARE_DECIMALS)) });
        break;
      }
    }
  }

  const depositors = [...balances]
    .filter(([account, shares]) => shares > 0n && account.toLowerCase() !== DEAD_ADDRESS.toLowerCase())
    .map(([account, shares]) => ({ account, shares }))
    .sort((a, b) => (b.shares > a.shares ? 1 : -1));

  // The leader's seed is minted at creation without a Deposited event; the factory's VaultCreated records it.
  const creation = created[0];
  if (creation) {
    const seedTimes = await blockTimes(client, [creation.blockNumber]);
    activity.unshift({
      kind: 'seed',
      time: seedTimes.get(creation.blockNumber) ?? 0,
      account: creation.args.leader as Address,
      amount: creation.args.seed as bigint,
      txHash: creation.transactionHash,
    });
    holderEvents.push({
      time: seedTimes.get(creation.blockNumber) ?? 0,
      kind: 'in',
      account: creation.args.leader as Address,
      usd: usd(creation.args.seed as bigint),
    });
  }

  return {
    points: sampled.points,
    samples: { asked: sampled.asked, failed: sampled.failed },
    activity: activity.reverse(),
    depositors,
    holderEvents,
  };
}

/**
 * Share price, supply and NAV at `samples` evenly spaced blocks from creation, one Multicall3 call per block. Failed
 * blocks are counted, not hidden; when every block failed the read throws, so react-query retries and keeps the last
 * good answer instead of showing an empty history.
 */
async function samplePrices(
  client: PublicClient,
  vault: Address,
  from: bigint,
  to: bigint,
  samples: number,
): Promise<{ points: HistoryPoint[]; asked: number; failed: number }> {
  const span = to - from;
  const count = BigInt(Math.max(2, Math.min(samples, Number(span) + 1)));
  const blocks = [
    ...new Set(Array.from({ length: Number(count) }, (_, i) => from + (span * BigInt(i)) / (count - 1n))),
  ];

  const contract = { address: vault, abi: openVaultAbi } as const;
  const read = (blockNumber: bigint) =>
    client.multicall({
      contracts: [
        { ...contract, functionName: 'sharePrice' },
        { ...contract, functionName: 'totalSupply' },
        { ...contract, functionName: 'netAssets' },
      ],
      allowFailure: false,
      blockNumber,
    });
  const [values, times] = await Promise.all([Promise.allSettled(blocks.map(read)), sampleTimes(client, blocks)]);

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

async function blockTimes(client: PublicClient, blocks: bigint[]): Promise<Map<bigint, number>> {
  const headers = await Promise.all(blocks.map((blockNumber) => client.getBlock({ blockNumber })));
  return new Map(headers.map((header) => [header.number, Number(header.timestamp)]));
}

/** Block times of the sample blocks, each on its own: a refused header fails that sample only. */
async function sampleTimes(client: PublicClient, blocks: bigint[]): Promise<Map<bigint, number>> {
  const headers = await Promise.allSettled(blocks.map((blockNumber) => client.getBlock({ blockNumber })));
  return new Map(
    headers.flatMap((h) => (h.status === 'fulfilled' ? [[h.value.number, Number(h.value.timestamp)] as const] : [])),
  );
}
