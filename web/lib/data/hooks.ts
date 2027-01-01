'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  useInfiniteQuery,
  useQueries,
  useQuery,
  useQueryClient,
  type InfiniteData,
  type QueryClient,
} from '@tanstack/react-query';
import type { Address, PublicClient } from 'viem';
import { useConfig, usePublicClient } from 'wagmi';
import { readContractsQueryOptions } from 'wagmi/query';

import { chain, factories, isLocal } from '@/lib/config/network';
import { OpenVault, VaultFactory } from '@/lib/contracts';
import { portfolioQueryOptions } from '@/lib/hooks/useAccountPortfolio';
import { fillsQueryOptions } from '@/lib/hooks/useFills';
import { hyperliquidVaultQueryOptions } from '@/lib/hooks/useHyperliquidVault';
import { useMarkets } from '@/lib/hooks/useMarkets';
import { historyQueryOptions } from '@/lib/hooks/useVaultHistory';
import type { VaultStateResult } from '@/lib/hooks/useVaults';
import { getInfoClient } from '@/lib/hyperliquid/clients';
import type { QueryLike } from '@/lib/sync/status';
import type { Market } from '@/lib/types/market';
import { TradingMode } from '@/lib/types/vault';
import { usdcToNumber } from '@/lib/utils/format';
import { accountKeys, readAccount } from '@/lib/vaults/sources/account';

import {
  activityEntity,
  configuredSources,
  depositorsEntity,
  fillsEntity,
  fundingEntity,
  platformEntity,
  positionsEntity,
  seriesEntity,
  tradesEntity,
  vaultEntity,
  vaultsEntity,
} from './entities';
import { indexerClient } from './indexer/client';
import { tradeRow } from './indexer/sources';
import type { TradesInput, VaultsInput } from './inputs';
import type {
  ActivityItem,
  DepositorRow,
  Fill,
  FundingRow,
  PlatformSummary,
  PositionRow,
  Series,
  SeriesMetric,
  TradeRow,
  VaultRecord,
  VaultRef,
} from './model';
import {
  PagingLost,
  type Entity,
  type PageCursor,
  type PagedEntity,
  type ReadEnv,
  type ResolvedPage,
  type SourceId,
} from './protocol';
import type { DirectReads } from './reads';
import { resolve, resolvePage } from './resolver';
import { mergeTrades, uniqueById } from './trades';

/**
 * The entity hooks: the only way a component or page hook gets data (APP_MAP "Data sources"). Each is one react-query
 * entry per input whose fetch is the resolver's walk down the entity's chain, so every component on a page shares
 * one answer and one fallback decision; the state says which source answered and when its data was read, for the
 * sync bar. Paged entities page through react-query's infinite query with cursors bound to their source.
 */

/** A query key from an input: JSON with addresses lower-cased (the same vault spelt two ways is one entry). */
export const keyOf = (input: unknown): string =>
  JSON.stringify(input, (_k, v: unknown) =>
    typeof v === 'string' && /^0x[0-9a-fA-F]{40}$/.test(v) ? v.toLowerCase() : typeof v === 'bigint' ? v.toString() : v,
  );

export type EntityState<T> = {
  data: T | undefined;
  /** Which source answered; null before the first answer. */
  source: SourceId | null;
  /** When the data behind the answer was read (unix s); null when the source cannot say or nothing answered. */
  asOf: number | null;
  /** The answer is older than the entity allows and nothing fresher answered. */
  stale: boolean;
  loading: boolean;
  fetching: boolean;
  /** No source answered (react-query keeps the last good answer through a failed refresh). */
  failed: boolean;
  /** When the answer arrived, unix ms (for the sync status). */
  updatedAt: number | null;
  query: QueryLike;
};

export type PagedState<T> = {
  rows: T[];
  source: SourceId | null;
  asOf: number | null;
  /** The first page has arrived. */
  answered: boolean;
  loading: boolean;
  failed: boolean;
  hasMore: boolean;
  more: () => void;
  pages: number;
  query: QueryLike;
};

type Options = { enabled?: boolean; refetchInterval?: number; staleTime?: number; key?: unknown };

/* ------------------------------------------------------------------------------------------ the reads */

/** The direct reads over the shared cache: each entry is the one the page hooks read, so nothing is fetched twice. */
export function directReads(
  queryClient: QueryClient,
  client: PublicClient | undefined,
  config: ReturnType<typeof useConfig>,
  markets: Market[] | undefined,
): DirectReads {
  return {
    history: (vault) => queryClient.fetchQuery(historyQueryOptions(client, vault)),
    portfolio: (user) => (isLocal ? Promise.resolve(null) : queryClient.fetchQuery(portfolioQueryOptions(user))),
    hyperliquidVault: (vault) => queryClient.fetchQuery(hyperliquidVaultQueryOptions(vault)),
    account: (user) =>
      queryClient.fetchQuery({
        queryKey: accountKeys.core(user, false, []),
        staleTime: 15_000,
        queryFn: () => readAccount(getInfoClient(), user, []),
      }),
    fills: (vault) => queryClient.fetchQuery(fillsQueryOptions(client, vault, markets, isLocal)),
    funding: async (user, fromMs) =>
      (await getInfoClient().userFunding({ user, startTime: fromMs })).map((f) => ({
        time: f.time,
        coin: f.delta.coin,
        usdc: Number(f.delta.usdc),
        szi: Number(f.delta.szi),
        rate: Number(f.delta.fundingRate),
      })),
    factoryVaults: async () => {
      if (!factories.length) return [];
      // Every factory's list (the current platform's first, each newest first), as useVaultList reads them.
      const lists = await queryClient.fetchQuery(
        readContractsQueryOptions(config, {
          contracts: factories.map((f) => ({
            address: f.address,
            abi: VaultFactory.vaults,
            functionName: 'vaults' as const,
          })),
        }),
      );
      const list = lists.flatMap((read) =>
        read.status === 'success' ? [...(read.result as readonly Address[])].reverse() : [],
      );
      if (!list.length) return [];
      // The same four reads per vault as useVaultList, so this is its cache entry.
      const reads = await queryClient.fetchQuery(
        readContractsQueryOptions(config, {
          contracts: list.flatMap((address) => [
            { address, abi: OpenVault.name, functionName: 'name' } as const,
            { address, abi: OpenVault.state, functionName: 'state' } as const,
            { address, abi: OpenVault.netAssets, functionName: 'netAssets' } as const,
            { address, abi: OpenVault.sharePrice, functionName: 'sharePrice' } as const,
          ]),
        }),
      );
      return list.flatMap((address, i) => {
        const state = reads[i * 4 + 1];
        const netAssets = reads[i * 4 + 2];
        if (state.status !== 'success') return [];
        const s = state.result as unknown as VaultStateResult;
        return [
          {
            address,
            kind: s.mode === TradingMode.Strict ? ('public' as const) : ('api' as const),
            stopped: s.emergency,
            netAssets: netAssets.status === 'success' ? usdcToNumber(netAssets.result as bigint) : null,
          },
        ];
      });
    },
  };
}

/** The read environment of this render: the direct reads over the app's cache and the indexer when it is on. */
function useReadEnv(): ReadEnv {
  const queryClient = useQueryClient();
  const client = usePublicClient({ chainId: chain.id });
  const config = useConfig();
  // The devnet's fill log needs the market list to name coins; Hyperliquid's fills do not.
  const markets = useMarkets();
  const marketData = isLocal ? markets.data : undefined;
  return useMemo(
    () => ({ reads: directReads(queryClient, client, config, marketData), indexer: indexerClient }),
    [queryClient, client, config, marketData],
  );
}

/* --------------------------------------------------------------------------------------- the generic */

function useEntity<I, T>(entity: Entity<I, T>, input: I, options: Options = {}): EntityState<T> {
  const env = useReadEnv();
  const query = useQuery({
    queryKey: ['data', entity.name, keyOf(options.key ?? input)],
    enabled: options.enabled ?? true,
    staleTime: options.staleTime ?? 15_000,
    refetchInterval: options.refetchInterval ?? 30_000,
    // The resolver already tried every source; a retry would only repeat the walk.
    retry: false,
    queryFn: ({ signal }) => resolve(entity, input, { env, signal }),
  });
  return {
    data: query.data?.data,
    source: query.data?.source ?? null,
    asOf: query.data?.asOf ?? null,
    stale: query.data?.stale ?? false,
    loading: query.isLoading,
    fetching: query.isFetching,
    failed: query.isError,
    updatedAt: query.data ? query.dataUpdatedAt : null,
    query,
  };
}

function usePagedEntity<I, T>(entity: PagedEntity<I, T>, input: I, options: Options = {}): PagedState<T> {
  const env = useReadEnv();
  const queryClient = useQueryClient();
  const queryKey = ['data', entity.name, keyOf(options.key ?? input)];
  const query = useInfiniteQuery({
    queryKey,
    enabled: options.enabled ?? true,
    staleTime: options.staleTime ?? 15_000,
    refetchInterval: options.refetchInterval ?? 30_000,
    retry: false,
    initialPageParam: null as PageCursor | null,
    queryFn: ({ pageParam, signal }) => resolvePage(entity, input, pageParam, { env, signal }),
    getNextPageParam: (last) => last.nextCursor,
  });
  // The source a cursor was bound to stopped answering: start over from the first page, which the resolver now
  // takes from whichever source is healthy. Rows from two sources are never spliced.
  const lost = query.error instanceof PagingLost;
  const key = keyOf(queryKey);
  useEffect(() => {
    if (lost) void queryClient.resetQueries({ queryKey: JSON.parse(key) as unknown[], exact: true });
  }, [lost, key, queryClient]);
  const pages = useMemo(() => query.data?.pages ?? [], [query.data]);
  const rows = useMemo(() => pages.flatMap((p) => p.rows), [pages]);
  return {
    rows,
    source: pages[0]?.source ?? null,
    asOf: pages.at(-1)?.asOf ?? null,
    answered: query.data !== undefined,
    loading: query.isFetching,
    failed: query.isError && !lost,
    hasMore: Boolean(query.hasNextPage),
    more: () => void query.fetchNextPage(),
    pages: pages.length,
    query,
  };
}

/* -------------------------------------------------------------------------------------- the entities */

/** Rows the depositor tables ask for at a time, and how many pages `useAllDepositors` follows on its own. */
export const DEPOSITOR_PAGE = 200;
const AUTO_PAGES = 5;

const refKey = (ref: VaultRef | undefined) => (ref ? { address: ref.address, kind: ref.kind } : null);

/** Every vault's record: the indexer's list, or the direct records of our vaults. `byAddress` finds one. */
export function useVaults(input: VaultsInput) {
  const state = useEntity(vaultsEntity, input, {
    refetchInterval: 60_000,
    staleTime: 30_000,
    // The share price moves every read; the records are refreshed on the interval, not re-asked on each tick.
    key: input.ours.map((v) => ({ address: v.address, kind: v.kind, leader: v.leader ?? null })),
  });
  const byAddress = useMemo(() => new Map((state.data ?? []).map((r) => [r.address.toLowerCase(), r])), [state.data]);
  return { ...state, byAddress: (address: Address) => byAddress.get(address.toLowerCase()) };
}

/** One vault's record (either kind); `record` null until a source answers. */
export function useVault(ref: VaultRef | undefined) {
  const state = useEntity(vaultEntity, ref as VaultRef, { enabled: Boolean(ref), key: refKey(ref) });
  return { ...state, record: state.data ?? null };
}

/** A vault's depositors, largest value first, a page at a time (`more()` loads the next). */
export function useDepositors(ref: VaultRef | undefined, pageSize = DEPOSITOR_PAGE) {
  return usePagedEntity(
    depositorsEntity,
    { ...(ref as VaultRef), limit: pageSize },
    {
      enabled: Boolean(ref),
      refetchInterval: 60_000,
      staleTime: 30_000,
      key: { ...refKey(ref), leader: ref?.leader ?? null, limit: pageSize },
    },
  );
}

/** The depositor list of one of our vaults for the Studio and Factsheet tables: the first pages, fetched on their
 *  own up to AUTO_PAGES × DEPOSITOR_PAGE rows (our vaults are far below that); null until the first page. */
export function useAllDepositors(ref: VaultRef | undefined): DepositorRow[] | null {
  const { rows, pages, hasMore, more, loading, answered } = useDepositors(ref);
  useEffect(() => {
    if (hasMore && !loading && pages < AUTO_PAGES) more();
  }, [hasMore, loading, pages, more]);
  return answered ? rows : null;
}

/**
 * The connected wallet's own row in each of the vaults it holds (the portfolio, the sidebar): the first page of each
 * vault's depositor list (our vaults are far below a page), the wallet's row picked out. Keyed by lower-case address;
 * a vault whose list has not answered is absent, one without a row for the wallet maps to null.
 */
export function useHoldingRows(refs: readonly VaultRef[], user: Address | undefined): Map<string, DepositorRow | null> {
  const env = useReadEnv();
  const who = user?.toLowerCase();
  return useQueries({
    queries: refs.map((ref) => ({
      queryKey: [
        'data',
        'depositors',
        keyOf({ address: ref.address, kind: ref.kind, leader: ref.leader ?? null, limit: 1000 }),
      ],
      enabled: Boolean(who),
      staleTime: 30_000,
      refetchInterval: 60_000,
      retry: false,
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        resolvePage(depositorsEntity, { ...ref, limit: 1000 }, null, { env, signal }),
    })),
    combine: (results) =>
      new Map(
        results.flatMap((r, i) =>
          r.data
            ? [
                [
                  refs[i].address.toLowerCase(),
                  r.data.rows.find((d) => d.account.toLowerCase() === who) ?? null,
                ] as const,
              ]
            : [],
        ),
      ),
  });
}

/** A vault's own events (seed, deposits, withdrawals, payouts, a stop), newest first, page by page. */
export function useActivity(address: Address | undefined, pageSize = 50): PagedState<ActivityItem> {
  return usePagedEntity(
    activityEntity,
    { address: address as Address, limit: pageSize },
    { enabled: Boolean(address) },
  );
}

/** The vault account's fills, newest first, page by page. */
export function useFills(address: Address | undefined, pageSize = 50): PagedState<Fill> {
  return usePagedEntity(fillsEntity, { address: address as Address, limit: pageSize }, { enabled: Boolean(address) });
}

/** Funding payments of the vault account since `fromMs`. */
export function useFunding(address: Address | undefined, fromMs: number): EntityState<FundingRow[]> {
  return useEntity(fundingEntity, { address: address as Address, fromMs }, { enabled: Boolean(address) });
}

/** The vault account's open perp positions. */
export function usePositions(address: Address | undefined): EntityState<PositionRow[]> {
  return useEntity(positionsEntity, { address: address as Address }, { enabled: Boolean(address) });
}

/** One chart line of a vault: its share price, NAV, PnL index or TVL through time. */
export function useSeries(ref: VaultRef | undefined, metric: SeriesMetric): EntityState<Series> {
  return useEntity(
    seriesEntity,
    { ...(ref as VaultRef), metric },
    { enabled: Boolean(ref), refetchInterval: 60_000, key: { ...refKey(ref), metric } },
  );
}

/** The platform's totals. */
export function usePlatform(): EntityState<PlatformSummary> {
  return useEntity(platformEntity, {}, { refetchInterval: 60_000 });
}

export type TradesState = PagedState<TradeRow> & {
  /** This deployment has a source for trades (the indexer); without one the blocks are not rendered. */
  served: boolean;
  /** The live channel is open. */
  live: boolean;
};

/**
 * Trades newest first (the Discover feed: the large trades of every vault; a vault page: every trade of one vault),
 * a page at a time, then live: the indexer's `trades` channel sends new rows and partial rows that grew, merged by
 * id into the first page (lib/data/trades.ts). The page read refreshes every minute as a safety net.
 */
export function useTrades(input: TradesInput, options: { enabled?: boolean } = {}): TradesState {
  const served = configuredSources.includes('indexer');
  const enabled = served && (options.enabled ?? true);
  const key = {
    vault: input.vault?.toLowerCase() ?? null,
    all: input.all ?? false,
    perVault: input.perVault ?? null,
    limit: input.limit,
  };
  const state = usePagedEntity(tradesEntity, input, { enabled, refetchInterval: 60_000, staleTime: 30_000, key });
  const queryClient = useQueryClient();
  const [live, setLive] = useState(false);
  const vault = input.vault?.toLowerCase();
  const all = input.all ?? false;
  const queryKey = keyOf(['data', tradesEntity.name, keyOf(key)]);
  useEffect(() => {
    if (!enabled || !indexerClient) return;
    const subscription = vault
      ? all
        ? { type: 'trades' as const, vault, all: true }
        : { type: 'trades' as const, vault }
      : { type: 'trades' as const };
    return indexerClient.subscribe(
      subscription,
      (message) => {
        if (message.channel !== 'trades') return;
        const rows = message.data.map(tradeRow);
        queryClient.setQueryData<InfiniteData<ResolvedPage<TradeRow>, PageCursor | null>>(
          JSON.parse(queryKey) as unknown[],
          (data) => {
            if (!data || !data.pages.length) return data;
            const [first, ...rest] = data.pages;
            return { ...data, pages: [{ ...first, rows: mergeTrades(first.rows, rows) }, ...rest] };
          },
        );
      },
      setLive,
    );
  }, [enabled, vault, all, queryKey, queryClient]);
  // A live row merged into the first page can come back in a later one ("more"): each trade is listed once.
  const rows = useMemo(() => uniqueById(state.rows), [state.rows]);
  return { ...state, rows, served, live };
}

export type { VaultRecord };
