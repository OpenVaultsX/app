'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Address } from 'viem';
import { useAccount, useReadContracts } from 'wagmi';

import { SMALL_TVL_USD } from '@/lib/config/constants';
import { openVaultAbi, OpenVault } from '@/lib/contracts';
import { useAccountPortfolios, useAccountPortfoliosSync } from '@/lib/hooks/useAccountPortfolio';
import { useHyperliquidVaultFacts } from '@/lib/hooks/useHyperliquidVaultFacts';
import { useHyperliquidVaults } from '@/lib/hooks/useHyperliquidVaults';
import { useMarkets } from '@/lib/hooks/useMarkets';
import { useMyDeposits } from '@/lib/hooks/useMyDeposits';
import { useNow } from '@/lib/hooks/useNow';
import { useSavedVaults } from '@/lib/hooks/useStored';
import { useVaultHistories } from '@/lib/hooks/useVaultHistory';
import { profileRegistryAddress, useProfiles } from '@/lib/hooks/useVaultProfile';
import { useVaultList } from '@/lib/hooks/useVaultList';
import { resultOf } from '@/lib/math/depositors';
import { fromQuery, mergeStates, settled as settledState, type SyncInput } from '@/lib/sync/status';
import { marketLabel } from '@/lib/types/market';
import { sameAddress } from '@/lib/utils/address';
import { sharesToNumber } from '@/lib/utils/format';
import { TradingMode } from '@/lib/types/vault';
import { kindOfMode } from '@/lib/vaults/kinds';
import type { HolderResult, VaultStats } from '@/lib/vaults/stats';

import { statsOf, withHlRecord, withRecord } from './apply';
import { hyperliquidStats, identityOf, ourHolding, ourVaultStats, type DetailsState } from './direct/stats';
import { configuredSources } from './entities';
import { directPathEnabled } from './gate';
import { useHoldingRows, useVaults } from './hooks';
import type { VaultRef } from './model';

/** Per-vault terms read beside the list's summary, in this order (the direct path only). */
const TERMS = ['performanceFeeBps', 'lockupSeconds', 'maxExposureBps', 'lists'] as const;
/** Hyperliquid vaults shown in Discover on the direct path: the largest ones (their list runs to thousands). Vaults
 *  the wallet saved or has money in are added whatever their size, so the sidebar, compare and portfolio find them. */
const HYPERLIQUID_SHOWN = 40;
/** The longest the ranked panels wait for the paced vaultDetails before ranking on the stats file's figures. */
const FACTS_WAIT_MS = 1500;

const indexerConfigured = configuredSources.includes('indexer');

/** The wallet's position in one vault: what it is worth, what was put in and taken out, what it made. */
export type Holding = { vault: VaultStats; value: number; result: HolderResult | null };

/**
 * Every vault's statistics in the VaultStats shape: the one place the app gets them from (Discover, the landing, the
 * sidebar, the portfolio, compare, the vault pages' headers).
 *
 * Two paths, chosen per answer of the `vaults` entity (lib/data):
 *  - the indexer: one `vaults` answer carries every figure of every vault, ours and Hyperliquid's (`statsOf`); the
 *    browser issues no per-vault read for the lists, only the connected wallet's own balances (`useMyDeposits`);
 *  - direct (no indexer configured, or it failed or answered stale): the factory's list and summaries, each vault's
 *    event log and `portfolio`, the stats file and the paced `vaultDetails`, the terms and profile multicalls, made
 *    into VaultStats by direct/stats.ts. These reads are not issued at all while the indexer answers.
 * Both paths compute with `lib/math`, so the figures agree.
 */
export function useVaultStats() {
  const now = useNow(30_000);
  const markets = useMarkets();
  const [saved] = useSavedVaults();
  const { address: user } = useAccount();

  // The direct path (the factory's list) feeds the entity its refs; with the indexer answering the list has none to
  // give and the indexer lists every vault it knows.
  const [direct, setDirect] = useState(!indexerConfigured);
  const ours = useVaultList(direct);
  const ourRefs = useMemo<VaultRef[]>(
    () =>
      direct
        ? ours.vaults.map((v) => ({
            address: v.address,
            kind: kindOfMode(v.state.mode),
            leader: v.state.leader,
            price: v.sharePrice !== null ? sharesToNumber(v.sharePrice) : null,
          }))
        : [],
    [direct, ours.vaults],
  );
  const records = useVaults({ ours: ourRefs });
  useEffect(() => {
    if (directPathEnabled(records, indexerConfigured)) setDirect(true);
    else if (records.source === 'indexer' && !records.stale && !records.failed) setDirect(false);
  }, [records.source, records.stale, records.failed, records]);
  const fromIndexer = !direct && records.source === 'indexer';

  /* ------------------------------------------------------------------------------------ the direct path */

  const ourVaults = ours.vaults;
  const histories = useVaultHistories(
    ourVaults.map((v) => v.address),
    undefined,
    direct,
  );
  const portfolios = useAccountPortfolios(
    ourVaults.map((v) => v.address),
    direct,
  );
  const portfoliosSync = useAccountPortfoliosSync(
    ourVaults.map((v) => v.address),
    direct,
  );
  const terms = useReadContracts({
    contracts: ourVaults.flatMap((v) =>
      TERMS.map((functionName) => ({ address: v.address, abi: openVaultAbi, functionName })),
    ),
    query: { enabled: direct && ourVaults.length > 0, staleTime: 60_000 },
  });
  // The leader's showcase text for every vault: one multicall on the VaultProfileRegistry, whatever the vault's
  // factory (plus the legacy stores for vaults not imported yet; useProfiles).
  const profiles = useProfiles(
    ourVaults.map((v) => ({ address: v.address, factory: v.factory })),
    direct,
  );
  const hyperliquidList = useHyperliquidVaults(direct);

  // Where the wallet has money: our vaults (shares at the live price) and Hyperliquid vaults through its account. The
  // wallet's own balances are a live read on either path (one multicall over our vaults).
  const ourAddresses = useMemo<Address[]>(
    () =>
      fromIndexer
        ? (records.data ?? []).filter((r) => r.kind !== 'hyperliquid').map((r) => r.address)
        : ourVaults.map((v) => v.address),
    [fromIndexer, records.data, ourVaults],
  );
  const myDeposits = useMyDeposits(ourAddresses);
  const mine = myDeposits.data?.byVault;
  const wrapper = myDeposits.data?.wrapper ?? null;

  const hyperliquid = useMemo(() => {
    if (!direct) return [];
    const all = hyperliquidList.data ?? [];
    const top = all
      .filter((v) => v.tvl >= SMALL_TVL_USD)
      .sort((a, b) => b.tvl - a.tvl)
      .slice(0, HYPERLIQUID_SHOWN);
    const wanted = new Set([...saved, ...(mine?.keys() ?? [])]);
    const extra = all.filter((v) => wanted.has(v.address.toLowerCase()) && !top.includes(v));
    return [...top, ...extra];
  }, [direct, hyperliquidList.data, saved, mine]);
  const facts = useHyperliquidVaultFacts(
    hyperliquid.map((v) => v.address),
    direct,
  );
  const recordOf = records.byAddress;

  // Drafts (public vaults their leader has not started): one `draft()` multicall over the public vaults that may be
  // one, on either path (the indexer's records do not say). A vault of an earlier factory has no draft(): not one.
  const maybeDrafts = useMemo<Address[]>(
    () =>
      fromIndexer
        ? (records.data ?? []).filter((r) => r.kind === 'public').map((r) => r.address)
        : ourVaults.filter((v) => v.state.mode === TradingMode.Strict && !v.state.activated).map((v) => v.address),
    [fromIndexer, records.data, ourVaults],
  );
  const draftReads = useReadContracts({
    contracts: maybeDrafts.map((address) => ({ address, abi: OpenVault.draft, functionName: 'draft' }) as const),
    query: { enabled: maybeDrafts.length > 0, staleTime: 30_000, refetchInterval: 60_000 },
  });
  const drafts = useMemo(
    () =>
      new Set(
        maybeDrafts.filter((_, i) => draftReads.data?.[i]?.result === true).map((address) => address.toLowerCase()),
      ),
    [maybeDrafts, draftReads.data],
  );

  /* ---------------------------------------------------------------------------------------- the stats */

  const all = useMemo<VaultStats[]>(() => {
    const label = (asset: number) => marketLabel(markets.data, asset);
    if (fromIndexer) {
      return (records.data ?? []).flatMap((record) => {
        const s = statsOf(record, { marketLabel: label, mine: mine?.get(record.address.toLowerCase()) });
        return s ? [s] : [];
      });
    }
    const ourStats = ourVaults.map((v, i): VaultStats => {
      const read = <T>(k: number) => {
        const r = terms.data?.[i * TERMS.length + k];
        return r?.status === 'success' ? (r.result as T) : undefined;
      };
      const fee = read<number>(0);
      const lockup = read<number>(1);
      const cap = read<number>(2);
      const base = ourVaultStats({
        vault: v,
        history: histories[i]?.data,
        terms: {
          feeBps: fee === undefined ? undefined : Number(fee),
          lockupSeconds: lockup === undefined ? undefined : Number(lockup),
          exposureCapBps: cap === undefined ? undefined : Number(cap),
          markets: read<readonly [readonly number[], ...unknown[]]>(3)?.[0],
        },
        profile: profiles.data?.[i] ?? undefined,
        portfolio: portfolios[i],
        now,
        marketLabel: label,
        mine: mine?.get(v.address.toLowerCase()),
      });
      return withRecord(base, recordOf(v.address));
    });
    const hlStats = hyperliquid.map((v, i): VaultStats => {
      const figures = facts.facts[i];
      const details: DetailsState = figures
        ? { status: 'ready', figures }
        : { status: facts.failed[i] ? 'error' : 'loading' };
      const base = hyperliquidStats(identityOf(v), v, details, now, mine?.get(v.address.toLowerCase()));
      return withHlRecord(base, recordOf(v.address));
    });
    return [...ourStats, ...hlStats];
  }, [
    fromIndexer,
    records.data,
    ourVaults,
    histories,
    mine,
    terms.data,
    profiles.data,
    portfolios,
    hyperliquid,
    facts.facts,
    facts.failed,
    markets.data,
    now,
    recordOf,
  ]);
  // A draft shows only in its leader's own lists (useVaultStats' callers), never in anyone else's.
  const stats = useMemo<VaultStats[]>(
    () =>
      all.flatMap((v) => {
        if (!drafts.has(v.address.toLowerCase())) return [v];
        return sameAddress(v.leader, user) ? [{ ...v, draft: true }] : [];
      }),
    [all, drafts, user],
  );

  /* ------------------------------------------------------------------------------------- the holdings */

  // The wallet's rows in our vaults it has money in: from the indexer's depositor lists (one page per held vault), or
  // from the event logs on the direct path.
  const heldRefs = useMemo<VaultRef[]>(
    () =>
      fromIndexer
        ? stats
            .filter((v) => v.mode !== 'hyperliquid' && (v.mine ?? 0) > 0)
            .map((v) => ({ address: v.address, kind: v.mode, leader: v.leader, price: v.sharePrice }))
        : [],
    [fromIndexer, stats],
  );
  const heldRows = useHoldingRows(heldRefs, user);

  /** The wallet's holdings: each vault it has money in, with what it put in, took out and made (our vaults;
   *  Hyperliquid vaults: the value only). */
  const holdings = useCallback(
    (who: Address): Holding[] =>
      stats
        .filter((v) => (v.mine ?? 0) > 0)
        .map((v) => {
          let result: HolderResult | null = null;
          if (v.mode !== 'hyperliquid') {
            if (fromIndexer) {
              const row = heldRows.get(v.address.toLowerCase());
              if (row && row.putIn !== null && row.value !== null) {
                const r = resultOf(row.value, row.putIn, row.takenOut ?? 0);
                result = {
                  account: row.account,
                  shares: row.shares ?? 0,
                  value: row.value,
                  putIn: row.putIn,
                  takenOut: row.takenOut ?? 0,
                  since: row.since ?? 0,
                  earned: r.earned,
                  result: r.pct ?? 0,
                };
              }
            } else {
              const i = ourVaults.findIndex((o) => o.address === v.address);
              result = i >= 0 ? ourHolding(histories[i]?.data, v.sharePrice, who) : null;
            }
          }
          return { vault: v, value: v.mine ?? 0, result };
        })
        .sort((a, b) => b.value - a.value),
    [stats, fromIndexer, heldRows, ourVaults, histories],
  );

  /* ----------------------------------------------------------------------------------------- the sync */

  const recordsSync = {
    answered: records.data !== undefined,
    fetching: records.fetching,
    failed: records.failed,
    updatedAt: records.updatedAt,
  };
  /**
   * What the list reads, for the sync status (lib/sync/status). Indexer path: the one `vaults` answer (reported as
   * both chains: it carries HyperEVM and HyperCore facts) and the wallet's deposits. Direct path: the factory's list
   * and every vault's summary, their terms and profiles, the stats file and each of our vaults' `portfolio`; the
   * native vaults' vaultDetails are paced over a minute and fill their own cards, so they count as a running refresh,
   * not as a missing answer. The event-log reads (useVaultHistory) stay out: on the public RPC they fail for any
   * vault older than 1000 blocks (knowledge E1), and every figure from them already says "—" with its reason.
   */
  const sync: SyncInput = fromIndexer
    ? {
        hyperevm: mergeStates([recordsSync, user ? fromQuery(myDeposits) : null]),
        hyperliquid: recordsSync,
        indexer: settledState(true, {
          fetching: records.fetching,
          failed: records.failed,
          updatedAt: records.asOf ? records.asOf * 1000 : null,
        }),
        via: 'indexer',
      }
    : {
        hyperevm: mergeStates([
          ours.sync,
          ourVaults.length ? fromQuery(terms) : null,
          ourVaults.length && profileRegistryAddress ? fromQuery(profiles) : null,
          user ? fromQuery(myDeposits) : null,
        ]),
        hyperliquid: mergeStates([
          fromQuery(hyperliquidList),
          portfoliosSync,
          hyperliquid.length && !facts.settled
            ? { answered: true, fetching: true, failed: false, updatedAt: null }
            : null,
        ]),
      };

  /**
   * Every read a ranking depends on has answered (or failed). Indexer path: the `vaults` answer. Direct path: the
   * factory's list and summaries, the terms, each of our vaults' `portfolio`, Hyperliquid's list and the paced
   * vaultDetails of the native vaults shown (waited for at most FACTS_WAIT_MS: on a slow or rate-limited public API
   * they can take minutes). The ranked panels (lib/vaults/ranking) draw nothing before this.
   */
  const answered = (s: { answered: boolean; failed: boolean } | null | undefined) => !s || s.answered || s.failed;
  const [factsWaited, setFactsWaited] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setFactsWaited(true), FACTS_WAIT_MS);
    return () => clearTimeout(timer);
  }, []);
  const settled = fromIndexer
    ? records.data !== undefined
    : direct &&
      answered(ours.sync) &&
      (!ourVaults.length || answered(fromQuery(terms))) &&
      answered(portfoliosSync) &&
      answered(fromQuery(hyperliquidList)) &&
      (!hyperliquid.length || facts.settled || factsWaited);

  return {
    stats,
    holdings,
    /** USDC the wallet's personal VaultAccount holds outside any vault (useMyDeposits); null without an account. */
    wrapper,
    settled,
    /** Which source the list comes from; null before the first answer. */
    source: fromIndexer ? ('indexer' as const) : direct ? ('direct' as const) : null,
    isLoading: fromIndexer ? records.loading : !direct || ours.isLoading || histories.some((h) => h.isLoading),
    isDeployed: fromIndexer ? true : ours.isDeployed,
    byAddress: (address: Address) => stats.find((v) => sameAddress(v.address, address)),
    sync,
  };
}
