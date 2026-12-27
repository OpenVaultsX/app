# App map: where every figure comes from, what the vault settings do, what is missing

Status: survey, 2026-12-27, branch `feat/no-market-caps`. Code citations are `file:line` as of this branch. Hyperliquid
behaviour cites `docs/knowledge/hyperliquid-facts.md` IDs or a live read made today (section 2 and appendix A) on our
a fresh mainnet API vault (1000 USDC seed,
created block 54977146) and on the Hyperliquid vault Winwin a Hyperliquid vault.

Three kinds of vault appear on the site. Everything below is organised by kind:

| Kind | What | Where the truth is |
|---|---|---|
| `hyperliquid` | Hyperliquid's own vaults (HLP, leaders' vaults) | info API `vaultDetails`, the stats file `stats-data.hyperliquid.xyz/Mainnet/vaults`, the vault address's own account data (`clearinghouseState`, `portfolio`, `userFills`…) |
| `public` | our Strict vaults: every order goes through the contract | the contract (reads, events) is complete for money, shares, rules and orders sent; the vault's HyperCore account (info API, same address) gives positions, fills, funding, PnL |
| `api` | our Agent vaults: the leader's API key trades the account | the contract knows money in and out, shares, NAV and the tracked lists; it cannot see orders or fills (ARCHITECTURE.md "Trust model"), so the HyperCore account read through the info API is the only source of trading data |

---

## 0. Architecture: providers and two factories

### 0.1 Principle

One common interface per output, one provider per kind. Components render only the common types; everything
kind-specific (which request, which contract call, what is null and why) lives in the provider. A later read-only
indexer is a fourth source that a provider can take a field from without the components changing.

```
                 ┌────────────────────────┐   ┌──────────────────────────┐
  sources        │ HyperEVM RPC           │   │ Hyperliquid info API      │   ┌───────────────┐
                 │ (contract reads, logs) │   │ (+ WS subscriptions)      │   │ stats file    │
                 └───────────┬────────────┘   └────────────┬─────────────┘   └──────┬────────┘
                             │                              │                        │
  providers      ┌───────────▼──────────┐  ┌────────────────▼──────────┐  ┌──────────▼────────────┐
  (one per kind) │ providers/public.ts   │  │ providers/api.ts           │  │ providers/hyperliquid │
                 │ contract + account    │  │ contract + account (main) │  │ vaultDetails + file   │
                 └───────────┬──────────┘  └────────────────┬──────────┘  └──────────┬────────────┘
                             └──────────────┬───────────────┴────────────────────────┘
                                 ┌──────────▼───────────┐     ┌──────────────────────┐
  factories                      │ CardSummary          │     │ VaultDetail          │
  (common types)                 │ light, N vaults      │     │ full, one vault      │
                                 └──────────┬───────────┘     └──────────┬───────────┘
  consumers                 Discover cards/table/VOTW/curated,       Factsheet, HL vault page,
                            sidebar, Compare, Portfolio, Landing     Studio, Terminal account panel
```

Today the site already has half of this: `VaultStats` (`web/lib/vaults/stats.ts:48-123`) is the CardSummary type, and
`lib/vaults/adapters/ours.ts` / `lib/vaults/adapters/hyperliquid.ts` are its two providers (`ours` serves both of our
kinds). There is no VaultDetail type: the factsheet and the Hyperliquid page each assemble their own picture from
hooks (`useVault`, `useVaultHistory`, `useCoreAccount`, `useFills`, `useOutsideFunds`, `useHyperliquidVault`) and
render kind-specific JSX (`Factsheet.tsx` vs `HyperliquidVaultView.tsx`).

### 0.2 Factory 1: CardSummary (exists as `VaultStats`)

Used by Discover cards, table, vault of the week, curated lists (`components/Discover/*`), the sidebar, Compare,
Portfolio, Landing tables, Test cases. Definitions on the type in `stats.ts`; this table adds the exact source per kind,
cadence and cost, and what the indexer changes.

| Field | `hyperliquid` | `public` / `api` today | Gap today | With indexer |
|---|---|---|---|---|
| `name`, `leader`, `address` | stats file `summary.name/leader` (`listing.ts:99-116`) | `OpenVault.name()`, `state().leader` (`useVaults.ts:44-60`) | — | — |
| `mode`, `stopped`, `depositsClosed` | `'hyperliquid'`; `vaultDetails.allowDeposits` (`adapters/hyperliquid.ts:90`) | `state().mode`, `state().emergency`; leader-at-minimum check from `balanceOf(leader)`, `minLeaderShareBps` (`useVaults.ts:77-93`) | — | — |
| `tvl` | stats file `summary.tvl` (page: last `accountValueHistory`) | `netAssets()` | ok | — |
| `sharePrice` | null (`hlNoShares`) | `sharePrice()` | — | — |
| `month` (30-day return) | `apr × 30/365` (`listing.ts:78`; V14: equals stats-file apr) | share price now ÷ share price 30 days ago from **120 (page) / 48 (list) historical `eth_call`s** (`useVaultHistory.ts:14`, `useListedVaults.ts:31`) | P0: empty vault → null; a vault under 30 days shows "New" even with trading data; rate-limited RPC drops samples silently (`samplePrices` `allSettled` → `[]`) | exact: stored per block |
| `sinceLaunch` | PnL index first→last (`historyFromPortfolio`) | first→last share price sample | same sampling gap | exact |
| `maxDrawdown`, `monthDrawdown` | PnL index (weekly samples before the last month: V14) | share-price samples | coarse: 48 samples over the life | exact |
| `createdAt`, `ageDays` | `summary.createTimeMillis` | first history point (fallback: `VaultCreated` log block) | — | — |
| `leaderStake`, `leaderStakeUsd` | `vaultDetails.leaderFraction` | leader's `Transfer`-derived balance ÷ supply (`ours.ts:77`) | needs the whole event log | exact, cheap |
| `depositors`, `depositorsCapped` | followers with equity > 0 minus "Leader"; capped at 100 (V14) | holders with shares > 0 from `Transfer` logs (`useVaultHistory.ts:117-120`) | log range on the public RPC (unbounded `getLogs` from creation) | exact: full list |
| `inProfit`, `medianResult` | followers' `allTimePnl` when uncapped; median null (`hlNotGiven`) | `holderResults` from `Deposited`/`Withdrawn`/`Transfer` (`stats.ts:162-206`) | same log dependence | exact |
| `feeBps`, `lockupSeconds` | `leaderCommission`; 4 d HLP / 1 d others (V1) | `performanceFeeBps()`, `lockupSeconds()` (one multicall, `useVaultStats.ts:24,37-44`) | — | — |
| `markets`, `exposureCapBps` | null | `lists()[0]` labelled via `useMarkets`, `maxExposureBps()` (public only) | API vault: "any market" | — |
| `history` | stitched PnL index (`portfolio.ts:41-76`) | share-price samples | fresh vault: < 2 points → "no history yet" | exact |
| `flowDay` | null (`hlNotGiven`) | `Deposited` − `Withdrawn` in 24 h | — | exact |
| `profile` | null | `VaultProfiles.profile(vault)` (`useVaultStats.ts:46-55`) | — | — |

Cost per refresh today: our vaults — one multicall for `vaults()`, 4 reads per vault every 15 s (`useVaults.ts:59`),
2 more per vault for the stake check, 4 terms per vault, 1 profile per vault, and per vault a history of 48 samples ×
3 reads + 48 `getBlock` + 1 `getLogs` + `getContractEvents(VaultCreated)` (`useVaultHistory.ts:66-82`), batched 20 per
JSON-RPC batch (`lib/config/wagmi.ts:5`); the public RPC answers bursts with `-32005 rate limited` (`wagmi.ts:16`,
seen today). Hyperliquid vaults — one stats file (9,482 entries live today, ~5 MB) every 5 min, then `vaultDetails`
for the 40 largest, paced 4 concurrent / 40 per minute (`useHyperliquidVaultFacts.ts:12-14`).

What the CardSummary should add (fields components already want): `pnlMonthUsd`/`pnlAllUsd` (ListedVault has them,
VaultStats does not), `positionsCount` and `exposureNow` (from `clearinghouseState`; a card should say "3 positions,
2.1x"), `accountValue` as distinct from `tvl` for ours (equal today, differs once money is on HyperEVM), `volumeMonth`
(`portfolio[*].vlm`), `lastTradeAt` (last fill time).

### 0.3 Factory 2: VaultDetail (new)

The full picture for one vault: the vault page, the Hyperliquid vault page, and the account parts of Studio and the
terminal. One type, built per kind.

```ts
// web/lib/vaults/detail.ts (target)
export type VaultDetail = {
  kind: 'public' | 'api' | 'hyperliquid';
  header: { name; leader; profile | null; live: boolean; stopped: boolean; depositsOpen: boolean; createdAt; ageDays; explorerUrl; hyperliquidUrl };
  figures: CardSummary;                         // the same numbers Discover shows, never a second definition
  series: {                                     // for every ChartPeriod (day | week | month | allTime)
    pnlUsd: Series;                             // trading PnL, deposits and withdrawals excluded
    accountValueUsd: Series;                    // size through time
    returnIndex: Series;                        // time-weighted return (share price for ours)
    sharePrice: Series | null;                  // ours only
    source: 'portfolio' | 'chain-samples' | 'indexer';
  };
  account: {                                    // the HyperCore account of the vault address
    perps: PerDex[];                            // main dex + each HIP-3 dex: accountValue, marginUsed, withdrawable, positions[]
    spot: SpotBalance[];                        // USDC, HYPE (gas), tokens
    openOrders: Order[];
    fills: Fill[];                              // newest first, with fee and closedPnl
    funding: FundingEntry[];                    // hourly, per coin
    ledger: LedgerEntry[];                      // deposits, withdrawals, transfers (the account's own history)
    outside: OutsideItem[];                     // ours: money the NAV does not count (sub-accounts, untracked vaults/dexes, staking, lending)
    volume: { day; week; month; allTime };      // portfolio[*].vlm
  };
  depositors: { rows: DepositorRow[]; complete: boolean; counted: number; inProfit: number | null; median: number | null };
  terms: Terms | null;                          // ours: VaultParams + platform tunables; hyperliquid: lock-up, commission, alwaysCloseOnWithdraw
  nav: NavBreakdown | null;                     // ours: EVM idle, in flight, per dex, tracked spot at oracle, HL vault equity, owed, held
  leader: LeaderData | null;                    // ours: agent/trader key state, tracked lists, builder, referral, gas HYPE, idle USDC
  gaps: Partial<Record<DetailField, GapReason>>;
};
```

Field contract per kind:

| Field | `hyperliquid` | `public` | `api` | Shown today |
|---|---|---|---|---|
| `series.pnlUsd`, `accountValueUsd` | `vaultDetails.portfolio[period]` (`perfSeries.ts:42-56`); same as `portfolio{user}` for the vault address (live: identical point counts) | `portfolio{user: vault}` — **not used**; the chart uses `earned` and `nav` from chain samples (`perfSeries.ts:27-36`) | same as public; the contract has no trading data | HL: yes. Ours: from chain samples only |
| `series.returnIndex` / `sharePrice` | PnL index (`historyFromPortfolio`) | `sharePrice()` at sampled blocks | same | yes (flat or empty on a fresh vault) |
| `account.perps[main]` | `clearinghouseState{user}` + WS `clearinghouseState` (`useCoreAccount.ts:33-46,59-67`) | same | same | Positions tab, Studio Trading, terminal |
| `account.perps[hip3]` | `clearinghouseState{user, dex}` per dex from `perpDexs` | same (`useOutsideFunds.ts:101-113` reads every dex, but only to flag "outside") | same | only as "outside funds" or in `DexFunds` for one strict market; **no positions table per dex** |
| `account.spot` | `spotClearinghouseState` | same | same | Positions tab "Spot tokens" (`HoldingsTables`) |
| `account.openOrders` | `frontendOpenOrders` + WS `openOrders` | same | same | Positions tab "Resting orders"; terminal |
| `account.fills` | `userFills` (+ WS) (`useFills.ts`) | same | same | Activity tab (10 rows), terminal |
| `account.funding` | `userFunding{user,startTime}` (live: 24 hourly rows/day for Winwin) | same | same | **no** (only `cumFunding.sinceOpen` per position in the terminal) |
| `account.ledger` | `userNonFundingLedgerUpdates` | same | same (`useVaultSuspicion.ts:22-29` reads it only to flag misuse) | **no** as a list |
| `account.volume` | `portfolio[*].vlm` | same | same | **no** |
| `depositors` | `vaultDetails.followers` (≤100, V14) | `Transfer`/`Deposited`/`Withdrawn` logs | same | yes, both |
| `terms` | `leaderCommission`, lock-up (V1), `alwaysCloseOnWithdraw`, `allowDeposits` | `VAULT_DETAIL_READS`, 18 getters (`lib/vaults/details.ts:8-27` via `useVault.ts:50-53`) + `VaultFactory.tunables()` | same minus strict-only fields | yes (Terms tab, Studio Settings) |
| `nav` breakdown | n/a | `netAssets()`, `state().idleAssets`, `pendingToCore`, `lists()`, per-dex `clearinghouseState`, `userVaultEquities` | same | **no**: only the total |
| `leader` | n/a | `trader`, `traderExpiry`, `lists()`, `builder`, `builderMaxFeeRate`, `spotBalance HYPE` | `state().agent`, `extraAgents` (`useVaultReadiness.ts:39-44`), `referral` (`useReferral.ts`), `lists()`, builder, HYPE | partly (LeaderPanel, ApiKeyPanel, StudioSettings) |

### 0.4 Target module layout

```
web/lib/vaults/
  kinds.ts            VaultKind = 'public' | 'api' | 'hyperliquid'; kindOf(address, factoryVaults)
  summary.ts          CardSummary (today's VaultStats, renamed or aliased) + GapReason
  detail.ts           VaultDetail, Series, PerDex, Fill, FundingEntry, LedgerEntry, DepositorRow, NavBreakdown, LeaderData
  providers/
    types.ts          interface VaultProvider { kind; summary(input): CardSummary; detail(input): VaultDetail }
                      interface SummaryInput / DetailInput (raw reads a provider needs: chain, info, file, indexer?)
    public.ts         today's adapters/ours.ts split: contract-first; account via info
    api.ts            same contract part; account via info is primary for trading
    hyperliquid.ts    today's adapters/hyperliquid.ts + account via info for the vault address
    indexer.ts        optional enrich(summary|detail, indexed): replaces history/depositors/flows when present
  sources/
    chain.ts          contract read sets (details.ts today), logs, sampled history
    account.ts        the HyperCore account read set for ANY address (clearinghouseState per dex, spot, orders,
                      fills, funding, ledger, portfolio, extraAgents, referral, userRateLimit) — the one place that
                      knows the info API's request names and weights; used by all three providers
    statsFile.ts      stats-data vaults file (listing.ts today)
web/lib/hooks/
  useCardSummaries()  today's useVaultStats: lists → providers → CardSummary[]
  useVaultDetail(address) kind → sources → provider.detail → VaultDetail (replaces useVault + useVaultHistory +
                      useCoreAccount + useFills + useOutsideFunds + useHyperliquidVault composition in pages)
web/components/
  Factsheet/*         renders VaultDetail for all three kinds (HyperliquidVaultView merges into it; kind only
                      changes which panels exist: Ticket vs WrapperPanel, Terms vs HL rules)
  Discover/*, Compare, Portfolio, Landing render CardSummary only (already true)
```

Migration order (each step ships on its own, no behaviour change until step 4):

1. Add `sources/account.ts` with one `readAccount(address, {dexes})` that returns the full account picture (reuses
   `useCoreAccount`'s mappers and `useOutsideFunds.readLive`). Add `userFunding`, `userNonFundingLedgerUpdates`,
   `portfolio`, per-dex `clearinghouseState`. One cache key per address; WS patches as today.
2. Add `detail.ts` + `providers/*.detail()` and `useVaultDetail`. Hyperliquid provider first (all its data is already
   in `useHyperliquidVault`), then `api`, then `public`.
3. Switch the chart of our vaults to `series` from `portfolio` (PnL $, account value $) with the share price from
   chain samples as a fourth line; keep chain samples as the return index until the indexer exists.
4. Make `Factsheet` render `VaultDetail` for all kinds; delete `HyperliquidVaultView`'s own layout.
5. Rename `VaultStats` → `CardSummary` (alias first), move adapters to `providers/`, split `ours.ts` into
   `public.ts`/`api.ts` where they differ (markets, exposure cap, trader vs agent).
6. Add `providers/indexer.ts` behind a feature flag: when the indexer answers, `history`, `depositors`, `flowDay`,
   `inProfit`, `medianResult`, `account.ledger` come from it; otherwise today's reads.

### 0.5 Indexer: which fields change

Read-only, no keys, no transactions; the site must keep working without it (`feedback_no_backend`). It would store,
per vault: block-sampled `sharePrice`/`netAssets`/`totalSupply` (every N blocks and at every event), all vault events
(list in `contracts/src/interfaces/IOpenVault.sol:10-75`), and a daily snapshot of the account from the info API.

| Field | Today | With indexer |
|---|---|---|
| `history` for every vault in Discover | 48 historical `eth_call`s per vault per visitor; empty on a rate-limited burst | one request; exact at every deposit/withdrawal |
| `depositors`, per-depositor put-in / taken-out / result, `inProfit`, `medianResult` | full `getLogs` from creation per vault per visitor; breaks at the RPC's log-range limit as vaults age | exact and complete |
| `flowDay`, deposits in the last hour (`pulse`, `useVaultStats.ts:118-129`) | from the same logs | exact, cheap |
| `maxDrawdown` | 48–120 samples | at every block with a trade |
| fee earned by the leader (`StudioOverview`, `leaderFeeShares`) | `PerformanceFeeTaken` logs | exact |
| Hyperliquid vaults' depositor count beyond 100 | capped (V14) | still capped: the indexer cannot see more than the API gives; it can only track the 100 listed over time |
| funding paid per period, volume per period | not shown | daily snapshots of `userFunding`, `portfolio.vlm` |

Not an indexer job: live positions, orders, NAV, share price (these stay live reads).

---

## 1. Pages × figures × source

Legend for "Source": C = contract read (`OpenVault`/`VaultFactory`/`VaultProfiles` via wagmi multicall), E = contract
events (`getLogs`), I = Hyperliquid info API request (`lib/hyperliquid/clients.ts`), W = info WebSocket, F = stats
file, B = computed in the browser. Cadence: react-query `refetchInterval`/`staleTime`.

### 1.1 Landing `/` (`components/Landing/Landing.tsx`, `VaultTables.tsx`)

| Figure | Kinds | Source | Cadence | Notes |
|---|---|---|---|---|
| Platform figures: TVL, vault count, "made for depositors, 30d" | public, api | C `netAssets`, B sum of `pnlMonth` from history samples (`useListedVaults.ts:18-24,60`) | 15 s list, 60 s history | `earned` is price change × min(supply before, after) (`metrics.ts:61-70`): an approximation of trading PnL; `portfolio.pnlHistory` is the exact figure |
| Vault table: name, mode, TVL, 30d, share price, max DD 30d | public, api (+ hyperliquid rows via `useListedVaults.all`) | C + 48 samples; F for HL | 15 s / 60 s | "Read from the vault contracts every 15 seconds" (`Landing.table.source`) |
| Platform fees shown | — | C `VaultFactory` getters (`usePlatformFees`) | — | — |

### 1.2 Discover `/app` (`components/Discover/*`, rules in `lib/vaults/discover.ts`)

| Block | Figures | Source | Correctness / gaps |
|---|---|---|---|
| Vault of the week (`DiscoverTop.tsx`, rule `discover.ts:75-88`) | 30-day return ÷ 30-day drawdown; ≥ 90 days, ≥ $10k TVL; chart of last 30 days (`heroSeries`) | CardSummary: ours from chain samples, HL from PnL index | Ours qualify only after 90 days with sampled history; HL `month` is `apr×30/365`, a different measure from ours (share price change). Stated on the page, still two definitions in one ranking |
| Top this month (`discover.ts:97-102`) | `month`, risk badge, TVL | same | same mixed definition |
| Curated: Top / Steadiest / Most skin / New (`discover.ts:108-133`) | `month`, `maxDrawdown`, `leaderStake`, `ageDays` | same | "Most skin" favours HL vaults whose `leaderFraction` is the leader's own money; ours derive stake from `Transfer` logs: fails silently when the log read fails (`stake` becomes 0, `ours.ts:77`) |
| Cards / table / phone deck (`VaultCard.tsx`, `VaultTable.tsx`, `Deck.tsx`) | name, leader, mode, TVL, 30d, since launch, max DD, depositors, in profit, median, stake, fee, lock-up, markets, 30-day sparkline | CardSummary | `markets` only for public vaults; API vault shows "any market (API)"; HL "markets on Hyperliquid". Gap hints via `useGapHint` (`VaultBits.tsx:19-25`) |
| Filters (drawdown, stake, age, kinds) | B over CardSummary | — | a vault without the figure passes only at the loosest setting (`discover.ts:164-172`) |
| Hyperliquid rows shown | 40 largest by TVL ≥ $10k, plus saved/held (`useVaultStats.ts:27,58-67`) | F + I `vaultDetails` ×40 | 40 `vaultDetails` per visitor per 5 min |

### 1.3 Our vault page `/vault/<addr>` (`components/Factsheet/Factsheet.tsx`, `FactsheetTabs.tsx`)

| Figure / control | Kinds | Source | Cadence | Correctness / gaps |
|---|---|---|---|---|
| Header: name, leader (profile name), mode tag, Live/Stopped, risk badge, explorer link | public, api | C `vaultDetailContracts` (`useVault.ts:50-53`), `VaultProfiles.profile` | 10 s | ok |
| Readiness strip (leader only) | api mainly | C `state().activated/agent`, I `extraAgents` (`useVaultReadiness.ts:39-44`), I `clearinghouseState.accountValue > 0` as "seed arrived" | 5 s until live | ok; live today: agent the agent key listed with `validUntil` 1806110313376 |
| Outside funds / Suspicion notices | public only since 2026-12-27 (an API vault is on the leader's conscience: no outside-funds or mode notice; risks R3, R8a, R15) | I `subAccounts`, `userVaultEquities`, `delegatorSummary`, `borrowLendUserState`, `perpDexs` + `clearinghouseState{dex}` per dex, `userAbstraction`, `spotClearinghouseState` (`useOutsideFunds.ts:86-141`); I `userNonFundingLedgerUpdates` (`useVaultSuspicion.ts:22-29`) | 30 s / 5 min | Good coverage. Note `useOutsideFunds` already reads every HIP-3 dex's state and then throws the positions away |
| Key figures: share price (+24 h), TVL, 30-day return, all-time, max DD, depositors (+in profit), leader stake | public, api | C `sharePrice`, `netAssets`; rest from CardSummary (chain samples + logs) | 10 s / 60 s | **"starts at $1.0000"** sub-label and `fresh = points.length < 2` (`Factsheet.tsx:94`): a vault with a live BTC short and −$4 PnL (today) still reads as fresh if the sample read fails. 24 h change needs a sample ≥ 24 h old |
| Chart: PnL ($) / TVL ($) / Return (%), periods 24H/7D/30D/All (`HistoryChart.tsx:14`, `perfSeries.ts:27-36`) | public, api | C samples: `earned` (approximation), `nav`, `sharePrice` | 60 s | **P0**: empty "No price history yet — The share price starts at $1.0000 and moves with the first trades" (`Factsheet.chart.none/noneBody`) when < 2 samples. `portfolio{user}` had 4 points for this vault 30 min after creation (appendix A.1), with PnL −6.19 and account value 996.28: the data exists |
| Ticket (deposit / withdraw) | public, api | C `quotePrices`, `depositCap`, permit nonce; withdraw flow `useWithdrawFlow` (`closeCost`, `measuring`, `closedInRound`, `cumPaid`) | 3–10 s | ok |
| Protect box | public, api | C terms | — | ok |
| Tab Positions (`FactsheetTabs.tsx:95-140`) | public, api | I `clearinghouseState` (main dex only), `spotClearinghouseState`, `frontendOpenOrders` + WS (`useCoreAccount.ts`) | WS + 30 s | **HIP-3 positions are not listed** (only the main dex is read here). Exposure sum ÷ NAV, cap text |
| Tab Activity (`:142-205`) | public, api | I `userFills` (10 rows: market, direction, notional, time) + E `Deposited`/`Withdrawn`/`WithdrawalPaid`/`EmergencyTriggered` + `WithdrawalsPanel` | 60 s / 60 s | No fee, no closed PnL, no funding, no explorer link per fill although `Fill` carries them (`useFills.ts`). `userFills` returns at most 2000 (Winwin live: exactly 2000); `userFillsByTime` pages |
| Tab Depositors (`:207-275`) | public, api | E logs → `holderResults` | 60 s | Largest ten; method note. Indexer makes it exact |
| Tab Terms (`:277-420`) | public, api | C `VAULT_DETAIL_READS` + `VaultFactory.tunables()` + factory constants | 10 s / 60 s | Complete. `trader`/`traderExpiry` (public) and `agent` (api) not shown here |
| Tab Leader (`:422-477`) | public, api | profile, `ledBy(all)` | — | ok |
| EmergencyPanel (stopped vaults) | public, api | C `emergencyAt`, `lastEmergencyCloseAt`, `holderCount`, `distributeCursor`, `paidPerShare`, `idleAssets`; actions `emergencyClose`, `emergencyCancel`, `distribute` | 5 s | ok |

### 1.4 Hyperliquid vault page `/hyperliquid/<addr>` (`components/HyperliquidVaultView/HyperliquidVaultView.tsx`)

| Figure | Source | Cadence | Notes |
|---|---|---|---|
| Header: name, leader (explorer link), Protocol/Leader vault, Open/Closed/Deposits off | I `vaultDetails` (`useHyperliquidVault.ts`), F row | 60 s / 5 min | ok |
| Chart PnL / Account value / Return, 4 periods | I `vaultDetails.portfolio` (`seriesFromPortfolio`) + PnL index | 60 s | This is the chart our vaults should have too |
| Key figures: TVL, 30-day (from APR), all-time, max DD, depositors (100 cap), leader stake, leader fee, lock-up, age | I `vaultDetails` fields, F `createTimeMillis` | — | each with a hint; `followers` includes zero-equity leavers (live: 89 entries, many at 0) handled by `depositorsOf` |
| Tabs: Positions / Depositors / About | I `clearinghouseState` main dex via `useCoreAccount(vault, true)`; `followers`; `description` | WS + 30 s | Same main-dex-only limit; no fills/funding/orders tabs though the account has them (Winwin live: 2000 fills, 24 funding rows/day) |
| Way in: `WrapperPanel` (personal `VaultAccount`) | C `VaultAccountFactory` | 4–8 s | ok |

### 1.5 Terminal `/vault/<addr>/trade` (`components/TradeTerminal/*`, `OrderForm/*`)

| Figure / control | Kinds | Source | Notes |
|---|---|---|---|
| Market list | public: `lists()[0]` labelled; api: **main-dex perps and spot only** (`TradeTerminal.tsx:87-94`: "the terminal does not read other dexes' balances yet") | I `meta`, `spotMeta`, `perpDexs`, `meta{dex}` (`useMarkets.ts`) | **An API vault cannot trade HIP-3 markets from the terminal** although the key can (A3/A11) |
| Book, BBO, candles, trades, asset ctx (mark, oracle, funding, OI) | all | W `l2Book`, `bbo`, `candle`, `trades`; I `metaAndAssetCtxs` | — |
| Account panel: account value, margin used, withdrawable, maintenance, leverage, positions, orders, fills, spot/perp USDC | all | I/W via `useCoreAccount`, `useFills` | main dex only |
| Vault NAV | public, api | C `netAssets` | — |
| Order entry | public: `placeOrder` via trading key (`useTraderKey`, `usePlaceOrder.ts`), checks `isMarket`, band, size locally first; api: `exchange.order` signed by the browser key (`useAgentExchange`) | C / Hyperliquid exchange API | Strict: `CountedOrders` releases resting cloids (`useReleaseRestingOrders`) |
| Notices | `idleMargin` + "Move {amount} to Hyperliquid" (`OrderNotices.tsx:50-62`, leader only, `deployToCore`) | C `state().idleAssets` | No notice "this market is on dex xyz: the vault must add the dex to its NAV and move margin there" |
| DexFunds (public, HIP-3 market selected) | `clearinghouseState{dex}` (`DexFunds.tsx:27-34`), `moveDexUsdc` via trading key | I, C | Labelled by dex name: the one place the UI names a dex |
| Hidden markets (public) | C `activeMarkets`, `lists`, I positions → `reactivate` (`useHiddenMarkets.ts`) | C, I | ok |

### 1.6 Studio `/vault/<addr>/studio` (`components/Studio/*`)

| Tab | Figures | Source | Notes |
|---|---|---|---|
| Overview | TVL, depositors (+new in period), net flows in/out, fee earned all time (fee shares × price), your stake, size-and-flows chart, recent activity, depositors' results | E logs (`dailyFlows`, `leaderFeeShares`, `newDepositorsSince` in `lib/vaults/studio.ts`), C | all event-log derived: indexer target |
| Trading | exposure now vs cap, `restingOpen`, active markets of `MAX_ACTIVE`, listed markets, band, order cap, positions table | C `restingOpen`, `activeMarkets(0)`, `lists` (`StudioTrading.tsx:45-50`), I positions (main dex) | API vault: "exposure is not checked on-chain"; no PnL, fees, funding, volume here either |
| Depositors | table (first deposit, net put in, value now, result) + monthly cohorts | E logs | indexer target |
| Share | share card (30-day / since launch, max DD, stake, fee), profile summary, links | CardSummary, `VaultProfiles` | ok |
| Settings | "Fixed in the contract" table (mode, fees, lock-up, min share, buffer, drawdown stop, markets, cap, band, order cap, created, contract), "What can change", **ApiKeyPanel** (api), **LeaderPanel** (both), Builder fee block (`StudioSettings.tsx:172-252`), Stop the vault | C | see section 3 for what is missing and what is unclear |

### 1.7 Create `/create` (`components/CreateVaultForm/*`)

Fields: mode (`ModeChoice`), name, symbol, fees (`FeeBlock`), rules (`RuleRows`: lock-up, min share, buffer, drawdown
stop off by default), markets + exposure (`MarketsBlock`, `MarketPicker`, `ExposureField`; public only), initial API
key address generated in the browser (api), seed (`SeedBlock`), gas HYPE. Reads: `VaultFactory.limits()`, `minSeed`,
`creationFee`, `minCoreGas`, `spotMarkets()`, `hip3Dexes()` (`useFactoryReads.ts`); writes `approve` + `createVault`
(`useCreateVault.ts:60-93`). Gap: no explanation at creation that an API vault will need to "add a dex" before trading
HIP-3, or "track" HLP before depositing there (section 3).

### 1.8 Portfolio `/portfolio`, Compare `/compare`, Test cases `/test-cases`, Admin `/admin`

| Page | Figures | Source | Notes |
|---|---|---|---|
| Portfolio (`Portfolio.tsx`) | value, result on what you put in, withdrawable now; holdings table (put in, value, allocation, result, lock-up left, withdraw); vaults you lead | `useVaultStats().holdings` (CardSummary + `ourHolding` from logs), C `lockedUntil`, `balanceOf`/`sharePrice` (`useMyDeposits.ts:37-38`), HL via personal `VaultAccount` equity | "put in / result" for HL vaults is null (`hlNotGiven`); indexer gives ours exactly |
| Compare (`Compare.tsx`) | up to 3 vaults: mode, TVL, month, since, max DD, depositors, in profit, median, stake, fee, lock-up, markets, exposure, history sparkline | CardSummary | ok |
| Test cases (`TestCases.tsx`, `lib/config/testCases.ts`) | scenario, note, TVL, tx links | config + CardSummary | `TEST_CASES` empty on this branch (fills after the new factory) |
| Admin (`AdminPanel/*`) | factory owner/pending, creation paused, modes, creation fee, min core gas, fee share, entry fee, builder, fee router, limits, **tunables** (`TunablesCard`), treasury HYPE/USDC, fee shares per vault + redeem, VaultAccountFactory settings, fixed constants | C `VaultFactory`, `FeeRouter`, `VaultAccountFactory` getters | complete for section 2/2a of `docs/PARAMETERS.md` |

---

## 2. Hyperliquid info endpoint inventory (for an account address)

`POST https://api.hyperliquid.xyz/info`, JSON body `{"type": …, "user": …}`. Our vault contracts have a HyperCore
account at the same address, so every "user" request works on them (live today). "Used" = where the site calls it;
"Should" = the proposal of section 0.3.

| Request (params) | Gives | Live: our vault an API vault of ours (2026-12-27) | Live: Winwin `0xa7f1…7c8e` | Used today | Should |
|---|---|---|---|---|---|
| `clearinghouseState` (`user`, optional `dex`) | main-dex (or named HIP-3 dex) margin summary, `withdrawable`, `assetPositions[]` with `szi`, `entryPx`, `positionValue`, `unrealizedPnl`, `liquidationPx`, `leverage`, `cumFunding` | accountValue 993.817187, one BTC short −0.08341 @ 49222, 8x cross, uPnL −4.34; `dex:"xyz"` → all zero | accountValue 207,736.11, 1 BTC position | `useCoreAccount` (main), `useOutsideFunds`/`DexFunds` (per dex) | positions table per dex for all kinds |
| `webData2` (`user`) | `clearinghouseState` + meta + open orders + more in one call | accountValue 995.985847 = `cast netAssets` at the same minute (995.985847) | — | no | optional: one call instead of three for the account panel |
| `spotClearinghouseState` (`user`) | spot `balances[]`: coin, token, total, hold, entryNtl | HYPE 0.03557769 (gas left after activation fee 0.01442231) | — | `useCoreAccount`, `useOutsideFunds` | show "gas HYPE left" in the leader panel |
| `openOrders` / `frontendOpenOrders` (`user`, optional `dex`) | resting orders (frontend version adds trigger/TP-SL fields) | `[]` (xyz too) | 0 | `frontendOpenOrders` in `useCoreAccount` | per dex |
| `userFills` (`user`, optional `aggregateByTime`) | last fills (≤ 2000 observed), each with `px`, `sz`, `dir`, `fee`, `closedPnl`, `hash`, `oid`, `crossed`, `liquidation` | 2 fills of one IOC order (fees 1.802558 + 0.044965 USDC); `aggregateByTime:true` merges them into one | 2000 (cap) | `useFills` | Activity tab with fee, closed PnL, explorer link; paging via `userFillsByTime` |
| `userFillsByTime` (`user`, `startTime`, optional `endTime`) | fills in a window | works with `startTime:0` | — | no | history beyond 2000 fills |
| `userFunding` (`user`, `startTime`, optional `endTime`) | hourly funding per coin: `usdc`, `szi`, `fundingRate` | `[]` (position < 1 h old) | 24 rows in the last 24 h | no | Funding tab / "funding paid, 30d" figure |
| `userNonFundingLedgerUpdates` (`user`, `startTime`) | deposits, withdrawals, transfers, vault transfers, account activation fee… | `accountActivationGas` 0.01442231 HYPE; `spotTransfer` 0.05 HYPE from `0x2222…2222` (our gas bridge); `send` 1000 USDC into perp from `0x6b9e…0a24` (the deposit path) | — | `useVaultSuspicion` (flags only) | account ledger list; cross-check of contract events |
| `historicalOrders` (`user`) | order history with status (`filled`, `open`, `canceled`…) | 2 rows for oid 643596344324 | — | no | Orders history tab |
| `portfolio` (`user`, `dex` accepted) | per window (`day`, `week`, `month`, `allTime`, and `perp*`): `accountValueHistory`, `pnlHistory`, `vlm` | 4 points per window within 30 min of creation; `accountValueHistory` 1002.46 includes spot HYPE at USD value, `perpAllTime` 1000.0 does not; PnL −6.19; `vlm` 4105.6. `dex:"xyz"` returned the same series as without (not dex-scoped, or ignored) | day 13 / week 64 / month 45 / allTime 82 points; same as `vaultDetails.portfolio` | HL only, through `vaultDetails` | **our vaults' PnL $ and account value $ charts from the first trade; volume figure** |
| `userVaultEquities` (`user`) | equity and `lockedUntilTimestamp` per Hyperliquid vault the account is in | `[]` | — | `useOutsideFunds` | leader panel "HLP: $x, locked until" |
| `extraAgents` (`user`) | API wallets with `validUntil` | `[{name:"leader", address:the agent key, validUntil:1806110313376}]` | — | `useVaultReadiness` | show key expiry (180 days, X14) and warn before it |
| `referral` (`user`) | `referredBy`, `cumVlm`, reward state, `builderRewards` | `referredBy: null`, cumVlm 4105.6 | — | `useReferral` (ApiKeyPanel) | keep; also `cumVlm` as the volume figure |
| `userAbstraction` (`user`) | `"disabled"` (Standard, V13) / `unifiedAccount` / … | `"disabled"` | — | `useOutsideFunds` | keep (mode check) |
| `userRole` (`user`) | `user` / `vault` / `agent` / `subAccount` | `{"role":"user"}` | `{"role":"vault"}` | no | kind detection for pasted addresses |
| `subAccounts` (`user`) | sub-accounts with states | `null` | — | `useOutsideFunds` | keep |
| `delegatorSummary`, `borrowLendUserState` (`user`) | staking; lending (`health`, per-token supply) | all zero; `tokenToState: []` | — | `useOutsideFunds` | keep |
| `activeAssetData` (`user`, `coin`) | leverage, `maxTradeSzs`, `availableToTrade`, `markPx` | BTC 8x cross, available 1509/482 | — | `useAssetLeverage` (terminal) | keep |
| `userRateLimit` (`user`) | the address's **exchange** request budget: `nRequestsUsed`, `nRequestsCap`, `cumVlm` | used 2, cap 14105 (= 10,000 + cumVlm 4105.6; same relation on `0x5f1c…`: 33282 = 10,000 + 23282.21) | — | no | show the key's remaining action budget to bot leaders |
| `vaultDetails` (`vaultAddress`) | name, leader, description, apr, `leaderFraction`, `leaderCommission`, `maxDistributable`, `allowDeposits`, `alwaysCloseOnWithdraw`, `followers` (≤100, V14), `portfolio` | `null` (not a Hyperliquid vault) | full (appendix A.2) | `useHyperliquidVault`, `useHyperliquidVaultFacts` | keep |
| `maxBuilderFee` (`user`, `builder`) | approved builder fee for a builder | 0 for the Safe address (the vault's builder is the leader, rate 50, per the explorer) | — | no | Builder block: confirm the approval landed (W6: failed actions are silent) |
| `perpDexs`, `meta{dex}`, `spotMeta`, `metaAndAssetCtxs`, `spotMetaAndAssetCtxs` | dex list (`xyz`, `para`, `io`, … H8), markets, contexts | — | — | `useMarkets`, `useMarketData` | dex **names** for the leader panel |
| Explorer `POST https://rpc.hyperliquid.xyz/explorer` `{"type":"userDetails","user"}` (X13) | every action of the account with HyperCore's `error` | `order` IOC, `updateLeverage` 8, `approveAgent` ×2 agents (0xb441… then the agent key), `SystemApproveBuilderFeeAction` 50 → `0x5f1c…`, `userSetAbstraction "i"`, all `error: null` | — | no | "Did the CoreWriter action land?" check for activate/setAgent/approveBuilder/track calls |
| `userTwapSliceFills`, `userDexAbstraction` | TWAP fills; (422: unknown type) | `[]`; 422 | — | no | — |

Rate limits (facts, not memory): the HyperEVM public RPC accepts at most 20 calls per JSON-RPC batch and answers
bursts with `-32005 rate limited`, retried with a growing pause (`web/lib/config/wagmi.ts:5,16`; `useVault.ts:66`
keeps the last good read). The info API's per-IP weight budget is stated only in a code comment ("vaultDetails weighs
20 of the 1200 per minute", `useHyperliquidVaultFacts.ts:11`) and is **not in `docs/knowledge`**: add a fact with the
docs page as source before building on it. `userRateLimit` concerns the exchange endpoint (actions), not info reads.
`userFills` returned exactly 2000 rows for Winwin: treat 2000 as the per-call cap and page with `userFillsByTime`.

---

## 3. Vault settings matrix

### 3.1 Set at creation, immutable (`VaultParams`, `contracts/src/types/VaultTypes.sol`; validated in
`VaultFactory._validate`, stored in `OpenVault.initialize` `OpenVault.sol:63-128`)

| Parameter | Public | API | In UI | Understandable | Missing |
|---|---|---|---|---|---|
| `name`, `symbol` | yes | yes | Create form; everywhere | yes | — |
| `mode` | Strict | Agent | `ModeChoice`, `ModeCompare` | yes | — |
| `performanceFeeBps`, `entryFeeBps`, `closeFeeBps` | yes | yes | `FeeBlock`; Terms tab; Studio Settings | yes | — |
| `minLeaderShareBps` | yes | yes | `RuleRows`; Terms; Studio "Your stake" | yes | — |
| `maxDrawdownBps` (10,000 = off; site default off) | yes | yes | `RuleRows`; Terms "Drawdown stop" | yes | — |
| `closeSlippageBps` | yes | shown only for Strict in Terms (`FactsheetTabs.tsx:312`) although API vaults store it | Terms (public) | partly | API vault's value is hidden; harmless (Agent mode charges `closeFeeBps + takerFeeBps`, ARCHITECTURE "Withdrawal") |
| `priceBandBps`, `maxOrderNotionalBps`, `markets[]`, `maxExposureBps` | yes | ignored | `MarketsBlock`, `ExposureField`; Terms; Studio Trading | yes | — |
| `initialAgent` | — | yes (0 = later) | key generated in browser (`CreateVaultForm`), `ApiKeyPanel` | yes | — |
| `lockupSeconds`, `liquidityBufferBps` | yes | yes | `RuleRows`; Terms | yes | — |
| seed, gas HYPE (`msg.value − creationFee ≥ minCoreGas`) | yes | yes | `SeedBlock`, gas field | yes | HYPE left on the account is never shown afterwards (section 3.2 `fundCoreGas`) |

### 3.2 Leader actions after creation (`OpenVaultOps.sol`, stubs with NatSpec in `OpenVault.sol:220-358`)

"For" is the one-sentence explanation the UI should carry. "UI" names the component and label.

| Action (`OpenVault.sol` line) | Who | Public | API | For (plain) | UI today | Understandable | Missing |
|---|---|---|---|---|---|---|---|
| `activate()` (:220, Ops:28) | anyone | yes | yes | Finishes the account setup (standard mode, builder, API key) once the seed has landed; the first deposit does it anyway. | LeaderPanel "Activate vault" (api, before activation); `VaultReadiness` step | yes | — |
| `deployToCore()` (:238, Ops:42) | leader | yes | yes | Sends USDC sitting in the contract on HyperEVM to the trading account as margin (deposits do this by themselves). | LeaderPanel "Move {amount} to Hyperliquid"; terminal notice `idleMargin` | yes | — |
| `withdrawFromCore(usd)` (:243, Ops:48) | leader; anyone after a stop (10 s pace, `FUNDS_REQUEST_DELAY` Base:65) | yes | yes | Brings USDC from the trading account back into the contract, e.g. to pay withdrawals at once; it stops being margin. | LeaderPanel "Move USDC" → "To HyperEVM" with confirm | partly: the heading "Move USDC" does not say which way; the note is three lines of mechanism | one sentence: "USDC on HyperEVM pays withdrawals instantly but is not margin. On Hyperliquid: $x; on HyperEVM: $y." with both balances shown |
| `fundCoreGas()` payable (:248, Ops:67) | anyone | yes | yes | Tops up the HYPE the account spends to send USDC back to HyperEVM (200k gas per transfer, W10; about 0.00002 HYPE each). | LeaderPanel "Add HYPE" (hint "HYPE pays for USDC transfers back to HyperEVM") | partly: no balance shown, no idea when it is needed | show `spotClearinghouseState` HYPE total (live: 0.0356 HYPE ≈ 1,700 transfers) and only offer the top-up when low |
| `setAgent(address)` (:256, Ops:73) | leader | — | yes | Replaces the API key that trades the account; the old one stops at once; an address is never reused (A14). | ApiKeyPanel "Replace key" / "Create key", export, bot how-to | yes | key expiry from `extraAgents.validUntil` (180 days, X14) and a warning before it |
| `setTrader(key, expiry)` payable (:264, Ops:80) | leader | yes | — | Lets a browser key send strict orders without a wallet prompt per order, for at most `maxTraderTtl`; HYPE sent goes to it for gas. | Terminal "Enable trading" (`useTraderKey.ts:89`), revoke (`:99`) | yes | not listed in Studio Settings (only "set and renewed from the terminal") |
| `placeOrder` / `cancelOrder` (:274/:284) | leader or trader | yes | — | The strict order path: contract checks market, band, size, exposure, then CoreWriter. | Terminal | yes | — |
| `moveUsdc(usd, toPerp)` (:315, Ops:237) | leader or trader | yes | yes (leader) | Moves USDC between the account's perp and spot balances (spot orders pay from spot). | **no UI** (`useVaultActions.moveUsdc` exists, unused) | — | needed for spot trading in the terminal; an API key cannot do `usdClassTransfer` (A2) but can `agentSendAsset` (A4) |
| `moveDexUsdc(dex, usd, toDex)` (:322, Ops:221) | leader or trader | yes (listed dexes only) | — (`WrongMode`) | Moves margin from the main perp balance to a HIP-3 dex (its markets settle in their own balance) and back. | `DexFunds` in the terminal when a HIP-3 market is selected: "{dex} keeps its own USDC: … Move here / Back to main" | yes | API vaults need the same move signed by the key (`agentSendAsset`, A4) — not built |
| `addPerpDex(dex)` (:330, Ops:245) | leader | only a dex of its listed markets (automatic on `moveDexUsdc`) | yes, ≤ 8 (`MAX_PERP_DEXES` Base:125) | The contract values the account dex by dex; it cannot see where the API key sent margin, so a HIP-3 dex counts in the share price only once the leader adds it. Trade on `xyz` without adding it → the NAV misses that money until `recover`. | LeaderPanel "HIP-3 markets in NAV" → number input "Add dex" | **no**: asks for a dex *index*; nobody knows that xyz = 1 | pick by name from `perpDexs` (live: xyz, para, io, …); show per-dex balance (`clearinghouseState{dex}`); offer it from the terminal when a HIP-3 market is chosen; show the current list from `lists()[1]` |
| `removePerpDex(dex)` (:335, Ops:253) | leader | — (`prune` does it) | yes, once empty | Stops reading an empty dex (saves gas on every NAV read). | **no UI** | — | list tracked dexes with a "Remove" when empty |
| `trackSpot(token, spotIndex)` (:343, Ops:270) | leader | listed pairs (automatic from the first buy) | pairs the factory allowed before creation | Counts a spot token (e.g. UBTC) in the share price at its perp oracle; untracked tokens count as zero. | **no UI** | — | pick from `VaultFactory.spotMarkets()`; show `spotClearinghouseState` tokens held but untracked (OutsideFunds already flags them as "Counted as zero") |
| `untrackSpot(token)` (:348, Ops:259) | leader | — | yes, once none held | Stops reading a token the vault no longer holds. | **no UI** | — | same list |
| `trackCoreVault(vault)` (:353, Ops:297) | leader | yes | yes, ≤ 4 (`MAX_CORE_VAULTS`) | Counts the vault's deposit in a Hyperliquid vault (HLP) in the share price; the API key can deposit there (A7) but the contract does not know unless told, and an untracked deposit found by `recover` stops an API vault. | LeaderPanel "HLP and Hyperliquid vaults — Track vault 0x…" | **no**: an address field; HLP's address is not offered | an "HLP" button (`0xdfc24b077bc1425AD1DEA75bCB6f8158E10Df303`, the address in `useOutsideFunds.ts:17`) plus a search of the stats file by name; show tracked vaults with equity from `userVaultEquities` |
| `untrackCoreVault(vault)` (:358, Ops:265) | leader | yes | yes, once equity is 0 | Stops reading a vault the account has left. | **no UI** | — | same list |
| `approveBuilder()` (:232, Stop:302) | anyone (same or lower rate); leader (raise or resend) | no effect on orders (builder applies to API orders only) | yes | Re-sends the platform's builder-fee approval when the platform changed it (fees to the platform on the key's orders). | Studio Settings "Builder fee" block (`StudioSettings.tsx:172-252`) | yes | confirm it landed via `maxBuilderFee` (W6) |
| `triggerEmergency(…)` (:373) | leader always; anyone on overdue withdrawal / drawdown | yes | yes | Stops the vault for good: closes everything, revokes the key, `distribute` pays everyone the same per share. | Studio Settings "Stop {name}" with typed confirmation; `WithdrawalsPanel` for overdue | yes | — |
| `setProfile` / `clearProfile` (`VaultProfiles.sol:53,71`) | leader | yes | yes | Showcase text (name, headline, pitch, avatar, links). | `ShowcaseEditor`, Studio Share | yes | — |
| Referral `setReferrer` (exchange API, browser key; `ApiKeyPanel`) | key | — | yes | The vault pays 4% less in fees; the platform earns 10% of them (V11). | ApiKeyPanel "Set referral" / "Referral code … is set" | yes | live: `referredBy: null` on our vault → the best-effort step did not run or failed; surface it in readiness |

### 3.3 Anyone's actions (keepers without a backend)

| Action | For | UI |
|---|---|---|
| `processWithdrawal(id, markets)`, `closeFor(id, markets)` (`OpenVault.sol:198,212`) | pay the queue / continue a closing round | `WithdrawalsPanel`, `useWithdrawFlow` |
| `checkpoint()` (:179) | roll the daily drawdown checkpoint | `useVaultActions.checkpoint` (no button found) |
| `claimHeld(to)` (:169) | collect a payout the contract could not send | Ticket (`Ticket.tsx:426`) |
| `prune(asset)` / `reactivate(asset)` (:297/:309, strict) | drop an empty market from the walks / bring a hidden position back | reactivate: OutsideFunds "Count it again"; prune: **no UI** |
| `emergencyClose`, `emergencyCancel`, `distribute`, `revokeAgent`, `sellUntrackedSpot`, `withdrawFromCore` after a stop (:385-433) | finish a stopped vault | `EmergencyPanel` (close, cancel, distribute); `sellUntrackedSpot` in `useVaultActions` only; `revokeAgent` no UI |
| `recover(kind, args)` (:442) | bring money the key parked elsewhere back where the NAV counts it (stops an API vault when only the key could have put it there) | OutsideFunds "Bring back" / "Report and stop", shown for public vaults only (owner, 2026-12-27); **no UI on an API vault** |
| `activate()`, `approveBuilder()` | see 3.2 | see 3.2 |

### 3.4 Platform: owner settings and live tunables

`VaultFactory.sol:277-396` (`setCreationFee`, `setMinCoreGas`, `setFeeRouter`, `setPlatformFeeShare`,
`setPlatformEntryFee`, `setCreationPaused`, `setModeEnabled`, `setLimits`, `setTunables`, `setSpotMarket`,
`setHip3Dex`, `setBuilder`) — all on `/admin`, documented in `docs/PARAMETERS.md` §2–2a. The six tunables every vault
reads live (`tunables()`, `VaultFactory.sol:259`) are shown to depositors in the Terms tab "Platform settings" with
bounds. Gap: the allowlists `spotMarkets()` / `hip3Dexes()` are read by the create form but not shown on `/admin` or
in the leader panel as "what you may track".

---

## 4. Gaps and plan

P0 = wrong or missing data that misleads depositors; P1 = confusing UX; P2 = nice to have. Size: S < half a day,
M 1–2 days, L more.

| # | Pri | What | Why | Where | Size |
|---|---|---|---|---|---|
| 1 | P0 | **Done 2026-12-27** (`providers/ours.ts` `ourSeries`, perp windows; share price as fourth line). Chart of our vaults from `portfolio{user: vault}`: PnL ($), account value ($), per period; keep share price as a fourth line from chain samples | Today a fresh vault shows "No price history yet"; the account had 4 portfolio points and −$6 PnL 30 min after creation. For API vaults the contract has no trading data at all, so this is the only honest chart. Note: `accountValueHistory` includes spot HYPE at USD (live 1002.46 vs perp 1000.0); subtract gas HYPE or use `perp*` windows plus spot USDC | `lib/performance/perfSeries.ts` (`seriesFromHistory` → take `portfolio`), `Factsheet.tsx:203-212`, new `sources/account.ts` | M |
| 2 | P0 | **Done 2026-12-27** (`sources/account.ts` `readAccount` + per-dex WS in `useCoreAccount`; dexes = `lists()[1]`; dex column). Positions per dex incl. HIP-3, for all three kinds | `useCoreAccount` reads only the main dex; an API vault trading `xyz` shows "No open positions" while `useOutsideFunds` reads the dex and discards the positions | `useCoreAccount.ts:59-67` → loop `perpDexs` like `useOutsideFunds.ts:101-113`; `PositionsTable` gets a dex column | M |
| 3 | P0 | **Done 2026-12-27** (price sub = 24 h change, else change since launch from `sharePrice()`; `fresh` removed). Fresh-vault key figures from live data: "30-day return: New" is right, but "Share price starts at $1.0000" must give way to "Share price 0.9960, −0.40% since launch (2 h)" from `sharePrice()` vs `INITIAL_PRICE`; `fresh` must not depend on sampled history | `Factsheet.tsx:94` ties "fresh" to RPC samples that fail under rate limiting | `Factsheet.tsx`, `adapters/ours.ts` (`sinceLaunch` fallback = `sharePrice − 1` when `createdBlock` known) | S |
| 4 | P0 | **Done 2026-12-27** (24 samples shared by page and list, one Multicall3 call per block, failures counted and shown, retries). History sampling that survives the public RPC: fewer samples (e.g. 24 for the list), one `multicall` per block instead of 3 reads, no silent drop (show "n of m samples failed" or retry), cache per session | `samplePrices` fires 120×3 + 120 `getBlock` per vault page, `allSettled` hides failures, `useListedVaults` does 48 per vault for every Discover visitor | `useVaultHistory.ts:144-183`, `useListedVaults.ts:31` | M |
| 5 | P0 | **Done 2026-12-27** (both kinds: PnL index of `portfolio` perp windows, `monthReturn`; HL APR only as a sub-label on its page). One definition of "30-day return" across kinds or a labelled difference in rankings | VOTW/Top compare our share-price return with HL's `apr×30/365`; both are "time-weighted" but computed from different series (ours: sampled price; HL: APR as Hyperliquid states it). With `portfolio` for ours we can compute both kinds the same way (PnL index) | `discover.ts:75-102`, `adapters/*` | M |
| 6 | P1 | Leader panel rewrite: named dexes ("xyz (trade.xyz)", "para", "io") from `perpDexs` with the account's balance on each (`clearinghouseState{dex}`) and Add/Remove; "HLP" button and a vault search for `trackCoreVault` with current equity (`userVaultEquities`); tracked lists from `lists()`; spot tokens held vs tracked with Track/Untrack from `spotMarkets()`; one sentence per block saying why ("the contract values the account dex by dex; tell it where your key trades") | Today: "HIP-3 markets in NAV — Add dex [index]", "HLP and Hyperliquid vaults — Track vault 0x…" | `components/LeaderPanel/LeaderPanel.tsx:128-190`, `i18n/messages.json` `LeaderPanel.*`, `useVaultActions` (add `removePerpDex`, `trackSpot`, `untrackSpot`, `untrackCoreVault`) | M |
| 7 | P1 | "Move USDC" block: show both balances (on Hyperliquid: perp USDC `withdrawable`/account value; on HyperEVM: `state().idleAssets`) and gas HYPE left (`spotClearinghouseState` HYPE), rename to "Where the vault's USDC is", hide "Add HYPE" unless HYPE < ~0.01 | engineer-speak, no numbers | `LeaderPanel.tsx:47-125`, messages | S |
| 8 | P1 | **Partly done 2026-12-27**: list = only what the vault may trade (`lib/terminal/markets.ts`); API vaults get "More markets" with Add dex / Track token; margin move by the key (`agentSendAsset`) still open. Terminal: let API vaults trade HIP-3 markets; when a HIP-3 market is selected and its dex is not in `lists()[1]`, show "Add xyz to the vault's value first" with the `addPerpDex` button, then the margin move (`agentSendAsset` by the key for API vaults, `moveDexUsdc` for public) | `TradeTerminal.tsx:87-94` hides HIP-3 for API vaults; without the dex in the NAV the share price would miss the money | `TradeTerminal.tsx`, `OrderNotices.tsx`, `DexFunds.tsx`, `useAgentExchange` | M |
| 9 | P1 | Activity tab: full fills table (fee, closed PnL, liquidation flag, explorer link via `hash`), funding rows (`userFunding`), ledger rows (`userNonFundingLedgerUpdates`), volume per period (`portfolio.vlm`), order history (`historicalOrders`); same tabs on the Hyperliquid vault page | the account has it all; the page shows 10 fills with 4 columns | `FactsheetTabs.tsx:142-205`, `useFills.ts`, new hooks in `sources/account.ts`; `HyperliquidVaultView.tsx` | M |
| 10 | P1 | NAV breakdown panel for our vaults: HyperEVM idle, in flight, main dex, each HIP-3 dex, tracked tokens at oracle, HL vault equity, owed to withdrawers, held closing costs; and "outside the NAV" from OutsideFunds in the same table | depositors see one number and a separate warning box; leaders cannot tell what the contract counts | new `NavBreakdown` in `detail.ts`; reads `netAssets`, `state`, `pendingToCore`, `totalOwed`, `totalHeld`, `lists`, per-dex state, `userVaultEquities` | M |
| 11 | P1 | **Referral part done 2026-12-27** (optional `referral` setup step, failure reason shown); key expiry still open. API key expiry and referral state in readiness: `extraAgents.validUntil` countdown (180 days max, X14), `referral.referredBy` null → "Set referral" step | key silently expires; referral step is best-effort and today did not land on the first vault | `useVaultReadiness.ts`, `lib/vaults/setupSteps.ts`, `ApiKeyPanel.tsx` | S |
| 12 | P1 | Confirm CoreWriter actions landed: after `activate`, `setAgent`, `approveBuilder`, `addPerpDex`, `trackCoreVault`, read the explorer `userDetails` (X13) or the matching info field and show "landed / HyperCore refused: …" | W6: a failed action is silent on the EVM | new `sources/explorer.ts`; readiness steps | M |
| 13 | P1 | Merge `HyperliquidVaultView` into `Factsheet` on `VaultDetail` (section 0.4 step 4) | two layouts, two sets of strings for the same figures | `components/Factsheet`, `components/HyperliquidVaultView` | L |
| 14 | P2 | CardSummary extras: positions count, exposure now, last trade, volume 30d; "trading now" marker on cards | cards say nothing about what the vault is doing | `stats.ts`, `adapters/*`, `VaultCard.tsx` | S–M |
| 15 | P2 | Add the info-API rate-limit fact to `docs/knowledge/hyperliquid-facts.md` (weights per request type, per-IP budget) with the docs page as source; size the `sources/account.ts` scheduler on it | the only statement is a code comment (`useHyperliquidVaultFacts.ts:11`) | knowledge file, `useHyperliquidVaultFacts.ts` | S |
| 16 | P2 | Admin and leader panel: show `spotMarkets()` and `hip3Dexes()` allowlists by name | the create form knows them; nobody else sees them | `AdminPanel/FactoryCard.tsx`, LeaderPanel | S |
| 17 | P2 | **Seam done 2026-12-27** (`providers/indexer.ts`: `indexer = null`, `enrichDetail`). Indexer-ready provider interface (`providers/indexer.ts` enrich step) and the field list of 0.5 | lets history, depositors, flows become exact without touching components | `lib/vaults/providers/*` | M (interface) |

---

### Implemented (2026-12-27, P0 slice)

`web/lib/vaults/`: `kinds.ts`, `summary.ts` (CardSummary = VaultStats alias), `detail.ts` (VaultDetail first slice:
series, account, leader referral, gaps), `providers/{types,ours,public,api,hyperliquid,indexer,index}.ts`,
`sources/account.ts`. Hooks: `useVaultDetail.ts` (`useOurVaultDetail`, `useHyperliquidVaultDetail`),
`useAccountPortfolio.ts`, `useVaultLists.ts` (`lists()`, `perpDexs`, platform allowlists). Vault page RPC per load:
was 120 × 3 reads + 120 headers (page) plus 48 × 3 + 48 (list) per vault; now 24 multicalls + 24 headers, one cache entry
for both. Info API added: `portfolio` once a minute per our vault (shared by Discover and the page), per-dex
`clearinghouseState` + `frontendOpenOrders` only for tracked HIP-3 dexes.
