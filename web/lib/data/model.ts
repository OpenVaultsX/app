import type { Address } from 'viem';

import type { Alert, MoneyRow, QueueItem, SuggestedAction } from '@/lib/indexer/model';
import type { DepositReason, DepositState } from '@/lib/math/deposits';
import type { TradeClass } from '@/lib/math/trades';
import type { ChartPeriod, PerfSeries, Series } from '@/lib/math/perfSeries';
import type { PortfolioRaw, PortfolioScope } from '@/lib/math/portfolio';
import type { RiskLevel } from '@/lib/math/risk';
import type { CoreAccountView, CorePositionView } from '@/lib/types/core';
import type { VaultKind } from '@/lib/vaults/kinds';
import type { GapReason, LeaderProfile } from '@/lib/vaults/stats';

/**
 * The domain models every source maps to (APP_MAP "Data sources"): the shapes the components already render, with
 * times in unix seconds unless a field says otherwise, USD as numbers, and `null` with a gap reason where a source
 * lacks a field, never a number in its place.
 */

export type { Series };

/** A vault named to a source: the address, its kind, and (for the direct record of one of our vaults) the leader and
 *  the share price the depositor results are valued at. */
export type VaultRef = {
  address: Address;
  kind: VaultKind;
  leader?: Address | null;
  price?: number | null;
};

/* ----------------------------------------------------------------------------------------- vault record */

/** Where the money is: the indexer's rows with `until` in seconds. */
export type VaultMoneyRow = Omit<MoneyRow, 'until'> & { until?: number };
export type VaultAction = SuggestedAction;
export type VaultAlert = Omit<Alert, 'until'> & { until?: number };
export type VaultQueueItem = Omit<QueueItem, 'requestedAt' | 'assetsUsd' | 'assetsRaw'> & {
  requestedAt: number;
  /** USDC, 6 decimals, as a decimal string. */
  assets: string;
};

export type VaultMoney = {
  /** When the money map was read (unix s). */
  asOf: number;
  rows: VaultMoneyRow[];
  queue: { owedUsd: number; shortfallUsd: number; items: VaultQueueItem[] } | null;
  actions: VaultAction[];
  alerts: VaultAlert[];
  gas: { hype: number } | null;
};

/** The depositor figures of a vault: holders now (the leader not counted), whether every deposit on record names its
 *  depositor, and the result figures over the holders (null while the record is partial: the known part is not a fair
 *  sample). */
export type DepositorFigures = {
  count: number;
  complete: boolean;
  inProfit: number | null;
  median: number | null;
};

export type VaultFlows = { dayIn: number; dayOut: number; hourIn: number; hourCount: number };

/** A native vault's ledger on the indexer's node: how far the depositor list reaches. */
export type HyperliquidLedger = {
  holders: number | null;
  everDepositors: number | null;
  unknownDeposits: { count: number; usd: number };
  complete: boolean;
};

type RecordField = 'history' | 'depositors' | 'flows' | 'money' | 'figures';

/**
 * Every figure a card, a list row, the sidebar or a vault page's header shows, as the indexer publishes them (one
 * `vaults` answer carries them for every vault, so the lists make no per-vault read). The direct source has no such
 * block (`figures` null): there direct/stats.ts computes the same figures with the same `lib/math` from their own reads.
 * Times in unix seconds, USD as numbers, fractions 0.05 for 5 %; null where the source does not know.
 */
export type VaultFigures = {
  name: string;
  leader: Address | null;
  created: number | null;
  state: 'live' | 'stopped' | 'closed' | 'pending';
  depositsClosed: boolean;
  /** The deposit verdict (`lib/math/deposits`), as the indexer computed it with the same rule. */
  depositState: DepositState;
  depositReason: DepositReason | null;
  /** Hyperliquid's `relationship.type` ('parent' for HLP); null for ours. */
  relationship: string | null;
  tvl: number | null;
  sharePrice: number | null;
  /** Time-weighted returns over each window (null where the record is shorter). */
  returns: { day: number | null; week: number | null; month: number | null; all: number | null };
  maxDrawdown: number | null;
  monthDrawdown: number | null;
  leaderStake: number | null;
  leaderStakeUsd: number | null;
  feeBps: number | null;
  lockupSeconds: number | null;
  /** Listed perp markets (asset ids) for a strict vault; null otherwise. */
  markets: number[] | null;
  exposureCapBps: number | null;
  /** Trading PnL over the last 30 days, USD. */
  pnlMonth: number | null;
  leaderEarnedUsd: number | null;
  /** The vault-of-the-week score when eligible (math/ranking). */
  votw: number | null;
  riskLevel: RiskLevel;
  recordDays: number | null;
  profile: LeaderProfile | null;
};

/**
 * What a vault's record says: the exact share-price line (ours) or PnL index (Hyperliquid), the depositor figures,
 * the flows, where the money is. The direct source has a record for parts of this only (the event log's depositors
 * and flows); the rest is null with its reason.
 */
export type VaultRecord = {
  address: Address;
  kind: VaultKind;
  asOf: number | null;
  /** A child vault (an internal strategy): the parent's address; everything else is null. */
  parent: string | null;
  /** The card and list figures (the indexer); null from the direct source, where direct/stats.ts computes them. */
  figures: VaultFigures | null;
  history: Series | null;
  depositors: DepositorFigures | null;
  flows: VaultFlows | null;
  money: VaultMoney | null;
  ledger: HyperliquidLedger | null;
  gaps: Partial<Record<RecordField, GapReason>>;
};

/* ------------------------------------------------------------------------------------------ vault detail */

/**
 * VaultDetail: the full picture of one vault for its page (and the account parts of Studio and the terminal), the same
 * type for all three kinds (APP_MAP §0.3): the chart series and the HyperCore account. The direct reads build it
 * (direct/detail.ts) and the vault's record puts in the exact share-price line where a source has one
 * (apply.ts `enrichDetail`). Components render this type only.
 */

/** Where a vault's chart comes from: the account's `portfolio`, share-price samples read from HyperEVM blocks, or the
 *  indexer. */
type SeriesSource = 'portfolio' | 'chain-samples' | 'indexer';

export type DetailSeries = {
  /** The chart lines for each period (pnl, value, index; `price` for our vaults). */
  byPeriod: Record<ChartPeriod, PerfSeries>;
  /** Where pnl / value / index come from. */
  source: SeriesSource;
  /** Which `portfolio` windows (perp only, or spot included); null when the source is not `portfolio`. */
  scope: PortfolioScope | null;
  /** Share-price samples asked for and failed (our vaults); null for Hyperliquid's. */
  priceSamples: { asked: number; failed: number } | null;
  /** 'loading' until the first answer; 'error' when no source answered (the chart says so, it never shows "no history"). */
  status: 'ready' | 'loading' | 'error';
};

/** The leader's account set-up as the API knows it (API vaults). */
export type LeaderData = {
  /** The platform referral code on the vault's account: 'set' (with its code), 'missing', 'notApplicable' (Hyperliquid
   *  would not take it for this vault), or still loading / not used. */
  referral:
    | { status: 'set'; code: string }
    | { status: 'missing' }
    | { status: 'notApplicable' }
    | { status: 'loading' | 'off' };
};

/** Fields of VaultDetail that can carry a gap reason. */
type DetailField = 'series' | 'account' | 'sharePrice' | 'leader';

export type VaultDetail = {
  kind: VaultKind;
  series: DetailSeries;
  /** The HyperCore account at the vault's address: main dex and every HIP-3 dex read (useCoreAccount). */
  account: CoreAccountView | null;
  leader: LeaderData | null;
  gaps: Partial<Record<DetailField, GapReason>>;
};

/** How far a vault account's `portfolio` read has got (useAccountPortfolio `portfolioState`). */
export type PortfolioState = { status: 'ready'; raw: PortfolioRaw } | { status: 'loading' | 'error' };

/* ------------------------------------------------------------------------------------------------ rows */

export type DepositorRow = {
  account: Address;
  role: 'depositor' | 'leader' | 'platform';
  /** First deposit (unix s); null where the source does not say. */
  since: number | null;
  /** USD put in and taken out; null where the source only knows the equity (Hyperliquid's follower list). */
  putIn: number | null;
  takenOut: number | null;
  /** Shares held (ours); null for Hyperliquid vaults. */
  shares: number | null;
  /** Value now, USD; null where no source has read it (a native depositor whose equity was never read). */
  value: number | null;
  /** value + takenOut − putIn (USD), and the same over putIn; null where put-in is unknown. */
  result: number | null;
  resultPct: number | null;
  holding: boolean;
};

export type ActivityItem = {
  kind: 'seed' | 'deposit' | 'withdrawal' | 'paid' | 'emergency';
  time: number;
  account: Address;
  /** USDC, 6 decimals. */
  amount: bigint;
  txHash: string;
  /** A stop's `EmergencyTriggered` reason code (lib/vaults/stopReason); null where the source did not give it. */
  reason?: number | null;
};

export type Fill = {
  /** Milliseconds; null where unknown. */
  time: number | null;
  coin: string;
  side: 'B' | 'A';
  px: number;
  sz: number;
  /** As Hyperliquid writes it: Open Long, Close Short, Long > Short; liquidations start with "Liquidation". */
  dir: string;
  /** Fee paid, USD; null where unknown. */
  fee: number | null;
  /** Realized PnL of a closing fill, USD (before the fee); null where unknown. */
  closedPnl: number | null;
  liquidation: boolean;
  /** Hyperliquid transaction hash, for the explorer link; null when unknown. */
  hash: string | null;
};

/**
 * One trade of a vault (the indexer's `Trade`, `lib/math/trades.ts`): the fills of one coin, side and class within
 * 60 s of each other. `large`: passes the rule notional ≥ max($10K, 2 % of the vault's TVL at the time), or the vault
 * was liquidated. Times in unix seconds; `updatedMs` is the live feed's watermark.
 */
export type TradeRow = {
  id: string;
  vault: Address;
  vaultName: string | null;
  vaultKind: VaultKind;
  time: number;
  lastTime: number;
  updatedMs: number;
  coin: string;
  dex: string | null;
  side: 'B' | 'A';
  dir: string;
  class: TradeClass;
  sz: number;
  notionalUsd: number;
  avgPx: number;
  fills: number;
  /** Realised PnL of the fills, USD before fees; null for an open. */
  closedPnl: number | null;
  feeUsd: number;
  tvlUsd: number | null;
  fraction: number | null;
  large: boolean;
  liquidation: { vaultLiquidated: boolean; method: string | null } | null;
  twap: boolean;
  hash: string | null;
  /** The burst is still open: more slices may fold in. */
  partial: boolean;
};

export type FundingRow = {
  /** Milliseconds. */
  time: number;
  coin: string;
  /** USD received (+) or paid (−). */
  usdc: number;
  szi: number | null;
  rate: number | null;
};

export type PositionRow = Pick<
  CorePositionView,
  'coin' | 'dex' | 'size' | 'entryPx' | 'positionValue' | 'unrealizedPnl' | 'liquidationPx' | 'leverage' | 'markPx'
> & { marginUsed: number | null };

export type SeriesMetric = 'sharePrice' | 'nav' | 'pnl' | 'tvl';

type PlatformFlows = { inUsd: number; outUsd: number; deposits: number; withdrawals: number };

export type PlatformSummary = {
  vaults: { total: number; public: number; api: number; hyperliquid: number | null; stopped: number };
  tvl: number;
  depositors: number | null;
  flows: { hour: PlatformFlows; day: PlatformFlows; week: PlatformFlows } | null;
  /** Large trades in the last 24 h (null from a source without the feed). */
  trades: { day: number } | null;
  gaps: Partial<Record<'hyperliquid' | 'depositors' | 'flows', GapReason>>;
};
