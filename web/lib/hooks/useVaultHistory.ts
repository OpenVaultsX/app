'use client';

import { useQueries, useQuery } from '@tanstack/react-query';
import { formatUnits, parseEventLogs, zeroAddress, type Address, type PublicClient } from 'viem';
import { usePublicClient } from 'wagmi';

import { chain, factories } from '@/lib/config/network';
import { OpenVault, VaultFactory } from '@/lib/contracts';
import { samplePrices } from '@/lib/hooks/vaultSamples';
import { valueOf } from '@/lib/vaults/math';
import { stopReasonCode } from '@/lib/vaults/stopReason';
import type { HistoryPoint } from '@/lib/math/series';
import type { HolderEvent } from '@/lib/math/depositors';
import { SHARE_DECIMALS, USDC_DECIMALS } from '@/lib/utils/format';

/**
 * Share-price samples per history, the same for the vault page and the vault list so both share one cache entry. The
 * page's PnL, account value and return come from the account's `portfolio` (lib/data/direct/detail.ts); these samples only
 * draw the share-price line and the 24-hour change. Each sample is one Multicall3 eth_call (share price, supply, NAV
 * at that block) plus its block header: 24 × 2 = 48 calls, three JSON-RPC batches of at most 20 (lib/config/wagmi.ts),
 * where the old 120 × 3 reads + 120 headers hit the public RPC's `-32005 rate limited`.
 */
const HISTORY_SAMPLES = 24;
const DEAD_ADDRESS = '0x000000000000000000000000000000000000dEaD';
const usd = (value: bigint) => Number(formatUnits(value, USDC_DECIMALS));

/** The feed's rows (lib/data/model.ts: the same shape from either source). */
export type ActivityItem = import('@/lib/data/model').ActivityItem;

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
    ...historyQueryOptions(client, vault as Address, samples),
    enabled: Boolean(vault && client && factories.length),
    refetchInterval: 60_000,
  });
}

/** Histories of several vaults at once, for the vault list (the direct path only: `enabled` false issues nothing). */
export function useVaultHistories(vaults: Address[], samples = HISTORY_SAMPLES, enabled = true) {
  const client = usePublicClient({ chainId: chain.id });
  return useQueries({
    queries: vaults.map((vault) => ({
      ...historyQueryOptions(client, vault, samples),
      enabled: enabled && Boolean(client && factories.length),
      refetchInterval: 60_000,
    })),
  });
}

/** The history's cache entry: the hooks above and the direct data source (lib/data) read the same one. */
export const historyQueryOptions = (client: PublicClient | undefined, vault: Address, samples = HISTORY_SAMPLES) => ({
  queryKey: ['vault-history', vault, samples] as const,
  staleTime: 60_000,
  retry: 3,
  retryDelay: (attempt: number) => Math.min(30_000, 2_000 * 2 ** attempt),
  queryFn: () => readHistory(client as PublicClient, vault, samples),
});

/** The feed's row for an `EmergencyTriggered` event, with the stop's reason code (null if it is not a known one). */
export const emergencyItem = (
  base: { time: number; txHash: string },
  caller: Address,
  reason: unknown,
): ActivityItem => ({ ...base, kind: 'emergency', account: caller, amount: 0n, reason: stopReasonCode(reason) });

async function readHistory(client: PublicClient, vault: Address, samples: number): Promise<VaultHistory> {
  const latest = await client.getBlockNumber();
  // The vault's creation, from whichever factory created it (the current platform's is asked first).
  let creation;
  for (const factory of factories) {
    const created = await client.getContractEvents({
      address: factory.address,
      abi: VaultFactory.VaultCreated,
      eventName: 'VaultCreated',
      args: { vault },
      fromBlock: BigInt(factory.startBlock),
      toBlock: latest,
    });
    creation = created[0];
    if (creation) break;
  }
  const start = creation?.blockNumber ?? latest;

  const [sampled, logs] = await Promise.all([
    samplePrices(client, vault, start, latest, samples),
    client.getLogs({ address: vault, fromBlock: start, toBlock: latest }),
  ]);
  const events = parseEventLogs({
    abi: [
      ...OpenVault.Deposited,
      ...OpenVault.Withdrawn,
      ...OpenVault.WithdrawalPaid,
      ...OpenVault.EmergencyTriggered,
      ...OpenVault.Transfer,
    ],
    logs,
  });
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
        // The shares wait in the queue; the amount is the estimate at the request's unit price. They leave the
        // holder as they are paid (WithdrawalPaid).
        activity.push({
          ...base,
          kind: 'withdrawal',
          account: event.args.user,
          amount: valueOf(event.args.shares, event.args.price),
        });
        break;
      case 'WithdrawalPaid':
        activity.push({ ...base, kind: 'paid', account: event.args.user, amount: event.args.assets });
        holderEvents.push({ time, kind: 'out', account: event.args.user, usd: usd(event.args.assets) });
        break;
      case 'EmergencyTriggered':
        activity.push(emergencyItem(base, event.args.caller, event.args.reason));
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

async function blockTimes(client: PublicClient, blocks: bigint[]): Promise<Map<bigint, number>> {
  const headers = await Promise.all(blocks.map((blockNumber) => client.getBlock({ blockNumber })));
  return new Map(headers.map((header) => [header.number, Number(header.timestamp)]));
}
