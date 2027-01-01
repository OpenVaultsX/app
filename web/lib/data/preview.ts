import { createPublicClient, http, type Address } from 'viem';

import { chain, deployment } from '@/lib/config/network';
import { OpenVault, VaultFactory, VaultProfiles } from '@/lib/contracts';
import { ageDays } from '@/lib/math/record';
import { leaderStake } from '@/lib/math/stake';
import type { CardVault } from '@/lib/share/card';

import { statsOf } from './apply';
import { INDEXER_HISTORY_STALE_S, INDEXER_TIMEOUT_MS, indexerClient } from './indexer/client';
import { indexerVault, indexerVaults } from './indexer/sources';
import type { DirectReads } from './reads';

/**
 * One of our vaults as a link preview shows it, read on the server: the picture's figures (app/og) and the page's
 * title and description (the vault layout's metadata). The pages themselves read in the browser through the entity
 * hooks; this is the same record without React: the indexer's when it is set and fresh, else the contracts', which
 * know no returns. Null: the factory did not make this address. Throws when nobody could say.
 */

const RPC_TIMEOUT_MS = 4000;
/** A vault's answer is reused for this long, so a link passed around costs a few reads a minute rather than one a
 *  visitor. No longer: a leader creates the vault, writes its profile and posts the link within a minute, and X keeps
 *  what it got. */
const KEEP_MS = 15_000;
const KEEP_ENTRIES = 500;
const LIST_MS = 2_000;
/** How long a page's metadata waits for the vault's record before it keeps the site's own: a crawler is given the
 *  page in time, while the read itself (RPC_TIMEOUT_MS, then the indexer) goes on for the picture and the next visitor. */
export const PREVIEW_BUDGET_MS = 1_500;

const client = createPublicClient({
  chain,
  // One eth_call for the reads made together (Multicall3).
  batch: { multicall: true },
  transport: http(undefined, { timeout: RPC_TIMEOUT_MS, retryCount: 1 }),
});

/** The factory's vaults, in lowercase. The list only grows, so it is read again only for an address that is not on it,
 *  and no more often than every LIST_MS: made-up addresses cost no reads of their own, here or at the indexer. */
let ours: ReadonlySet<string> = new Set();
let reading: { until: number; done: Promise<void> } | null = null;

/** What the indexer's sources read with; they ask nothing of the direct reads. */
const indexerContext = (now: number) => ({
  reads: null as unknown as DirectReads,
  indexer: indexerClient,
  now,
  signal: AbortSignal.timeout(INDEXER_TIMEOUT_MS),
});

/** Without an answer from the chain the indexer may still know the vault. Its list has Hyperliquid's own vaults too, and
 *  it can lag behind, so an address that is not on it is not ruled out: the read fails all the same. */
async function readOurs(factory: Address): Promise<void> {
  const add = (vaults: readonly string[]) => {
    ours = new Set([...ours, ...vaults.map((vault) => vault.toLowerCase())]);
  };
  try {
    add(await client.readContract({ address: factory, abi: VaultFactory.vaults, functionName: 'vaults' }));
  } catch (cause) {
    if (indexerClient) {
      const list = indexerVaults.read({ ours: [] }, indexerContext(Math.floor(Date.now() / 1000)));
      await list
        .then(({ data }) => add(data.filter(({ kind }) => kind !== 'hyperliquid').map(({ address }) => address)))
        .catch(() => null);
    }
    throw cause;
  }
}

async function isOurs(factory: Address, address: string): Promise<boolean> {
  if (ours.has(address)) return true;
  if (!reading || reading.until <= Date.now()) reading = { until: Date.now() + LIST_MS, done: readOurs(factory) };
  await reading.done.catch((cause: unknown) => {
    if (!ours.has(address)) throw cause;
  });
  return ours.has(address);
}

async function fromIndexer(address: Address, now: number): Promise<CardVault | null> {
  if (!indexerClient) return null;
  const { data, asOf } = await indexerVault.read({ address, kind: 'public' }, indexerContext(now));
  if (data.kind === 'hyperliquid' || asOf === null || now - asOf > INDEXER_HISTORY_STALE_S) return null;
  return statsOf(data, { marketLabel: String });
}

async function fromChain(address: Address, vaultProfiles: Address | undefined, now: number): Promise<CardVault> {
  const vault = { address } as const;
  const [name, leader, mode, feeBps, supply, createdBlock, profile] = await Promise.all([
    client.readContract({ ...vault, abi: OpenVault.name, functionName: 'name' }),
    client.readContract({ ...vault, abi: OpenVault.leader, functionName: 'leader' }),
    client.readContract({ ...vault, abi: OpenVault.mode, functionName: 'mode' }),
    client.readContract({ ...vault, abi: OpenVault.performanceFeeBps, functionName: 'performanceFeeBps' }),
    client.readContract({ ...vault, abi: OpenVault.totalSupply, functionName: 'totalSupply' }),
    client.readContract({ ...vault, abi: OpenVault.createdBlock, functionName: 'createdBlock' }),
    vaultProfiles
      ? client.readContract({
          address: vaultProfiles,
          abi: VaultProfiles.profile,
          functionName: 'profile',
          args: [address],
        })
      : null,
  ]);
  const [shares, block] = await Promise.all([
    client.readContract({ ...vault, abi: OpenVault.balanceOf, functionName: 'balanceOf', args: [leader] }),
    // How old the vault is only decides whether the card says "New".
    client.getBlock({ blockNumber: BigInt(createdBlock) }).catch(() => null),
  ]);
  return {
    address,
    name,
    leader,
    mode: mode === 0 ? 'api' : 'public',
    feeBps: Number(feeBps),
    leaderStake: leaderStake(shares, supply),
    month: null,
    sinceLaunch: null,
    maxDrawdown: null,
    ageDays: ageDays(block ? Number(block.timestamp) : null, now),
    profile: profile?.name ? { name: profile.name, headline: profile.headline } : null,
  };
}

async function read(address: Address): Promise<CardVault> {
  const now = Math.floor(Date.now() / 1000);
  // Not found, down, slow or stale: the contracts answer for themselves.
  const indexed = await fromIndexer(address, now).catch(() => null);
  return indexed ?? fromChain(address, deployment?.vaultProfiles, now);
}

const kept = new Map<string, { until: number; answer: Promise<CardVault> }>();

export async function readVaultPreview(input: Address): Promise<CardVault | null> {
  const address = input.toLowerCase() as Address;
  // Before anything is kept, so a made-up address takes no vault's place.
  if (!deployment || !(await isOurs(deployment.factory, address))) return null;
  const held = kept.get(address);
  if (held && held.until > Date.now()) return held.answer;
  const answer = read(address);
  kept.delete(address);
  kept.set(address, { until: Date.now() + KEEP_MS, answer });
  if (kept.size > KEEP_ENTRIES) kept.delete(kept.keys().next().value!);
  // A failed read is not kept: the next visitor asks again.
  answer.catch(() => kept.get(address)?.answer === answer && kept.delete(address));
  return answer;
}

/** readVaultPreview, or null when it has no answer within `budget` ms. The read is not given up: it stays kept and
 *  finishes for the picture route and the next visitor. */
export function readVaultPreviewWithin(input: Address, budget = PREVIEW_BUDGET_MS): Promise<CardVault | null> {
  let late: ReturnType<typeof setTimeout> | undefined;
  const gaveUp = new Promise<null>((resolve) => {
    late = setTimeout(resolve, budget, null);
  });
  return Promise.race([readVaultPreview(input), gaveUp]).finally(() => clearTimeout(late));
}
