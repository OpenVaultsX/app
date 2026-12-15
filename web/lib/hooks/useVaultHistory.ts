'use client';

import { useQueries, useQuery } from '@tanstack/react-query';
import { formatUnits, parseEventLogs, zeroAddress, type Address, type PublicClient } from 'viem';
import { usePublicClient } from 'wagmi';

import { chain, deployment } from '@/lib/config/network';
import { openVaultAbi, vaultFactoryAbi } from '@/lib/contracts';
import { cumulativeEarned, type HistoryPoint } from '@/lib/performance/metrics';
import type { HolderEvent } from '@/lib/performance/mine';
import { PRICE_DECIMALS, SHARE_DECIMALS, USDC_DECIMALS } from '@/lib/utils/format';

/** Samples per history: enough for a smooth month, few enough for one batched round of RPC calls. */
const SAMPLES = 120;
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
export function useVaultHistory(vault: Address | undefined, samples = SAMPLES) {
  const client = usePublicClient({ chainId: chain.id });
  return useQuery({
    queryKey: ['vault-history', vault, samples],
    enabled: Boolean(vault && client && deployment?.factory),
    staleTime: 60_000,
    refetchInterval: 60_000,
    queryFn: () => readHistory(client as PublicClient, vault as Address, samples),
  });
}

/** Histories of several vaults at once, for the vault list. */
export function useVaultHistories(vaults: Address[], samples: number) {
  const client = usePublicClient({ chainId: chain.id });
  return useQueries({
    queries: vaults.map((vault) => ({
      queryKey: ['vault-history', vault, samples],
      enabled: Boolean(client && deployment?.factory),
      staleTime: 60_000,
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

  const [points, logs] = await Promise.all([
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

  return { points, activity: activity.reverse(), depositors, holderEvents };
}

async function samplePrices(
  client: PublicClient,
  vault: Address,
  from: bigint,
  to: bigint,
  samples: number,
): Promise<HistoryPoint[]> {
  const span = to - from;
  const count = BigInt(Math.max(2, Math.min(samples, Number(span) + 1)));
  const blocks = [
    ...new Set(Array.from({ length: Number(count) }, (_, i) => from + (span * BigInt(i)) / (count - 1n))),
  ];

  const read = (blockNumber: bigint) =>
    Promise.all([
      client.readContract({ address: vault, abi: openVaultAbi, functionName: 'sharePrice', blockNumber }),
      client.readContract({ address: vault, abi: openVaultAbi, functionName: 'totalSupply', blockNumber }),
      client.readContract({ address: vault, abi: openVaultAbi, functionName: 'netAssets', blockNumber }),
    ]);
  const [values, times] = await Promise.all([Promise.allSettled(blocks.map(read)), blockTimes(client, blocks)]);

  const rows = blocks.flatMap((block, i) => {
    const value = values[i];
    if (value.status !== 'fulfilled') return [];
    const [price, supply, nav] = value.value;
    if (price === 0n) return [];
    return [
      {
        time: times.get(block) ?? 0,
        sharePrice: Number(formatUnits(price, PRICE_DECIMALS)),
        supply: Number(formatUnits(supply, SHARE_DECIMALS)),
        nav: Number(formatUnits(nav, USDC_DECIMALS)),
      },
    ];
  });
  return cumulativeEarned(rows);
}

async function blockTimes(client: PublicClient, blocks: bigint[]): Promise<Map<bigint, number>> {
  const headers = await Promise.all(blocks.map((blockNumber) => client.getBlock({ blockNumber })));
  return new Map(headers.map((header) => [header.number, Number(header.timestamp)]));
}
