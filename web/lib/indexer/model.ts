/**
 * The indexer's read API: one shape for every kind of vault (ours and Hyperliquid's native ones), and the rows around
 * it. This file is the contract: the site reads it and the indexer (its own repository) implements it by importing
 * these types. It has no imports and no runtime code.
 *
 * Conventions ("how much, of what, when"):
 * - Every amount is a USD number (`Usd`); where chain precision matters the raw integer is beside it as a decimal
 *   string (`*Raw`: USDC 6 decimals, shares and share prices 18 decimals).
 * - Every time is `{ ms, iso }`: unix milliseconds and the same instant as ISO-8601 UTC.
 * - Fractions are 0.05 for 5 % (returns, stakes, drawdowns); basis points stay integers named `*Bps`.
 * - Addresses are lower-case hex. `null` means "not known / not applicable", never 0.
 */

export type VaultKind = 'hyperliquid' | 'public' | 'api';

export type Time = { ms: number; iso: string };
export type Usd = number;

/** One data source's freshness: when it last answered, how recent its data is, what failed. */
export type SourceFreshness = {
  /** Which source this is, as the indexer names it (node files, RPC, Hyperliquid's info API, an explorer). */
  source: string;
  /** Last successful read. */
  okAt: Time | null;
  /** The newest data it delivered (block time, row time). */
  dataTime: Time | null;
  /** Seconds between `dataTime` and the answer's `asOf`. */
  lagS: number | null;
  error: string | null;
  errorAt: Time | null;
};

/** Freshness grouped the way a reader thinks: HyperEVM facts, HyperCore "now" facts, history; plus every source. */
export type Freshness = {
  evm: SourceFreshness | null;
  core: SourceFreshness | null;
  history: SourceFreshness | null;
  sources: Record<string, SourceFreshness>;
};

/** Every successful answer. `next` is the cursor for the following page where a request pages. */
export type Envelope<T> = { data: T; asOf: Time; freshness: Freshness; next: string | null };

export type ApiError = {
  error: {
    code:
      'bad_request' | 'not_found' | 'child_vault' | 'rate_limited' | 'method_not_allowed' | 'too_large' | 'internal';
    message: string;
    /** `child_vault` (HTTP 404): the address is an internal strategy of a parent vault (HLP's Strategy A/B/X,
     *  Liquidator, …), which takes money only from its parent; nobody deposits there. The parent's address, when known. */
    parent?: string | null;
  };
  asOf: Time;
};

/* ----------------------------------------------------------------------------------------------- vault */

export type VaultIdentity = {
  kind: VaultKind;
  address: string;
  name: string | null;
  leader: string | null;
  created: Time | null;
};

/** Fields only our contracts have (kind `public` = strict mode, `api` = Agent mode). */
export type OpenVaultFields = {
  mode: 'strict' | 'agent';
  createdBlock: number;
  activated: boolean | null;
  emergency: boolean | null;
  emergencyAt: Time | null;
  agent: string | null;
  performanceFeeBps: number | null;
  lockupSeconds: number | null;
  maxDrawdownBps: number | null;
  /** Strict mode: most perp notional of all positions together, in bps of the NAV (≥ 500 000: no cap); null in Agent mode. */
  maxExposureBps: number | null;
  /** The leader's showcase text from VaultProfileRegistry (their words, never a figure); null when none was written or the
   *  profiles contract is not configured. */
  profile: { name: string; headline: string; pitch: string; avatar: string; accent: number } | null;
  /** Listed perp markets (asset ids), tracked HIP-3 dexes (0 = main), tracked spot tokens, tracked HyperCore vaults. */
  markets: number[];
  perpDexes: number[];
  trackedSpots: { token: number; spotIndex: number }[];
  coreVaults: string[];
  /** The withdrawal queue and the permissionless calls that would move money towards it */
  queue: { owedUsd: Usd; shortfallUsd: Usd; items: QueueItem[] } | null;
  actions: SuggestedAction[];
  alerts: Alert[];
  /** The account's API keys (Agent mode). */
  agents: { name: string; address: string; validUntil: Time }[] | null;
  /** HyperCore's answer to recent CoreWriter actions (explorer `userDetails`). */
  coreActions: CoreAction[];
  /** When the contract was last read and at which block. */
  chainReadAt: Time | null;
  chainBlock: number | null;
};

/** Fields only Hyperliquid's native vaults have. */
export type HyperliquidVaultFields = {
  /** 'parent' (HLP), 'child' or 'normal'. Child vaults are never served as vaults (see `ApiError.child_vault`). */
  relationship: string | null;
  /** A parent's internal strategies: address, name and the account value each holds (summed into the parent's
   *  `now.tvl`); null for a normal vault. */
  children: { address: string; name: string | null; tvl: Usd | null }[] | null;
  leaderFraction: number | null;
  leaderCommission: number | null;
  /** `vaultDetails` or the node's state snapshot (`allow_deposits`, `is_closed`), whichever was read last. */
  allowDeposits: boolean | null;
  isClosed: boolean | null;
  description: string | null;
  /** Hyperliquid's own APR figure. */
  apr: number | null;
  /** When `vaultDetails` was last read. */
  detailsAt: Time | null;
  /** Where the depositor list comes from and how complete it is. */
  ledger: {
    firstAt: Time | null;
    lastAt: Time | null;
    /** Deposits no source has named a depositor for yet (vault-side history before 2025-09-27, backfill pending). */
    unknownDeposits: { count: number; usd: Usd };
    /** The node's state snapshot has been read, every wallet's own ledger backfilled, every deposit named. */
    complete: boolean;
    /** Wallets holding money now per the node's state snapshot (null until one was read). */
    holders: number | null;
    /** Every wallet that ever deposited: snapshot user states ∪ named ledger rows. */
    everDepositors: number | null;
    /** The state snapshot the holder list comes from. */
    stateAt: Time | null;
    stateHeight: number | null;
    /** Per-wallet history backfill from the public API: wallets to cover and wallets done. */
    backfill: { users: number; done: number };
  };
};

export type QueueItem = {
  id: number;
  owner: string;
  requestedAt: Time;
  tried: boolean;
  assetsUsd: Usd;
  assetsRaw: string;
  round: number;
  roundSent: boolean;
};

export type MoneyPlace =
  | 'evmFree'
  | 'evmOwed'
  | 'evmHeld'
  | 'evmUnclaimed'
  | 'inFlight'
  | 'perpFree'
  | 'perpPositions'
  | 'dexFree'
  | 'dexPositions'
  | 'spotUsdc'
  | 'token'
  | 'coreVault'
  | 'staking'
  | 'lending'
  | 'subAccount'
  | 'gasHype';

/** Where the money is: one row per place, who can move it towards a withdrawal, whether the share price counts it. */
export type MoneyRow = {
  place: MoneyPlace;
  /** Dex name, token coin, vault or sub-account address; null where not applicable. */
  where: string | null;
  dex?: number;
  usd: Usd | null;
  counted: boolean;
  mover: 'anyone' | 'leader' | 'key' | 'nobody' | 'none';
  until?: Time;
  /** Token amount for non-USD rows (HYPE for gas, staked HYPE). */
  amount?: number;
};

export type SuggestedAction = {
  kind:
    | 'processWithdrawal'
    | 'closeFor'
    | 'recover'
    | 'reactivate'
    | 'prune'
    | 'fundCoreGas'
    | 'triggerEmergency'
    | 'emergencyClose'
    | 'distribute'
    | 'checkpoint';
  code:
    | 'payNow'
    | 'bridgeFree'
    | 'sweepDex'
    | 'closePositions'
    | 'continueRound'
    | 'recoverDex'
    | 'recoverSub'
    | 'recoverMode'
    | 'reactivate'
    | 'prune'
    | 'gasLow'
    | 'overdue'
    | 'emergencyClose'
    | 'distribute'
    | 'drawdown';
  params: {
    id?: string;
    markets?: number[];
    kind?: number;
    args?: string;
    asset?: number;
    dex?: number;
    cancelAssets?: number[];
    cancelOids?: string[];
    maxHolders?: string;
  };
  usd?: Usd;
  where?: string | null;
  /** The call stops the vault for good. */
  stops: boolean;
  /** Needs repeating (a chunk per call, or a landing a block later). */
  repeat?: boolean;
};

export type Alert = {
  code:
    | 'untrackedDexPositions'
    | 'untrackedToken'
    | 'untrackedVault'
    | 'keyExpiring'
    | 'keyMissing'
    | 'gasLow'
    | 'actionRefused'
    | 'lockedVault'
    | 'ordersHoldMargin'
    | 'inFlight';
  usd?: Usd;
  where?: string | null;
  until?: Time;
  detail?: string;
  leaderOnly: boolean;
};

export type CoreAction = { hash: string; time: Time; type: string; error: string | null; coreBlock: number };

/** The vault right now. */
export type VaultNow = {
  /** Net assets (ours: `netAssets`; Hyperliquid: the vault account's value; for a parent vault its own account value
   *  plus the sum of its children's, which is what `vaultDetails.portfolio` reports as the vault's account value). */
  tvl: Usd | null;
  tvlRaw: string | null;
  /** USDC per share (ours only; Hyperliquid vaults keep equity per depositor). */
  sharePrice: number | null;
  sharePriceRaw: string | null;
  totalSharesRaw: string | null;
  /** The leader's share of the vault and its USD value. */
  leaderStake: number | null;
  leaderStakeUsd: Usd | null;
  /** Depositors holding money now, the leader not counted; `depositorsComplete` false when deposits with unknown
   *  depositors exist (Hyperliquid vaults before 2025-09-27). */
  depositors: number | null;
  depositorsComplete: boolean;
  /** Share of holders whose result is positive, and the median result over put-in (null without a record). */
  inProfit: number | null;
  medianResult: number | null;
  /** Open perp positions on the vault's account, summed. */
  positions: {
    count: number;
    notionalUsd: Usd;
    unrealizedPnl: Usd;
    marginUsed: Usd;
    coins: string[];
    readAt: Time;
  } | null;
  /** USDC free on HyperEVM (ours) — the part a withdrawal is paid from first. */
  idleUsd: Usd | null;
  money: MoneyRow[] | null;
  /** HYPE on the account for Core→EVM transfer gas (ours). */
  gasHype: number | null;
};

export type Windows<T> = { day: T; week: T; month: T; all: T };

/** Risk level 0 (no record yet) to 4, from the worst fall from a peak: under 5 % low, under 12 % medium, under 25 %
 *  high, otherwise very high (`web/lib/math/risk.ts`). */
export type RiskLevel = 0 | 1 | 2 | 3 | 4;

export type VaultPerformance = {
  /** Time-weighted return over each window: the change of the share price (ours, exact) or of the PnL index built
   *  from `portfolio` (Hyperliquid), the window ending at the record's last point; null where the record is shorter
   *  than the window (`web/lib/math/returns.ts`, the site's own function). */
  return: Windows<number | null>;
  /** Largest fall from a peak of the same line over the whole record (fraction) and over the last 30 days. */
  maxDrawdown: number | null;
  monthDrawdown: number | null;
  /** Vault-of-the-week score: 30-day return ÷ max(30-day drawdown, 5 %), only for vaults that qualify (90+ days of
   *  record, $10K+ TVL, running, not a protocol vault); null otherwise (`web/lib/math/ranking.ts`). */
  votw: number | null;
  riskLevel: RiskLevel;
  /** Whole days since creation. */
  recordDays: number | null;
  /** Realised + unrealised PnL of the account over each window, USD (from `portfolio`, null where not read). */
  pnl: Windows<Usd | null>;
  /** Trading volume over each window, USD (from `portfolio`). */
  volume: Windows<Usd | null>;
  /** Which `series` metrics exist for this vault (ask `{type:'series'}`). */
  series: ('sharePrice' | 'nav' | 'pnl' | 'tvl')[];
  /** Points of the share price (ours) or PnL index (Hyperliquid, a ratio starting at 1), oldest first, thinned to
   *  ≤ 400 (a sparkline): the line `return`, `maxDrawdown` and `monthDrawdown` are measured on. */
  sparkline: SeriesPoint[];
};

export type FlowWindow = { inUsd: Usd; outUsd: Usd; netUsd: Usd; deposits: number; withdrawals: number };

/** Deposits and withdrawals through the vault; the leader's seed is the leader's stake, not a flow, and is not in. */
export type VaultFlows = Windows<FlowWindow> & {
  /** Deposits in the last hour (count and USD): the "pulse". */
  hour: FlowWindow;
  lastAt: Time | null;
};

export type VaultFees = {
  /** Ours: performance fee in bps of profit; Hyperliquid: leader commission as a fraction. */
  performanceFeeBps: number | null;
  leaderCommission: number | null;
  entryFeeBps: number | null;
  /** What the leader has earned, lifetime: fee shares' value at the share price now (ours) or the commission paid
   *  out of every profitable withdrawal plus `vaultLeaderCommission` rows (Hyperliquid). */
  leaderEarnedUsd: Usd | null;
  /** Hyperliquid: distributions paid to depositors, lifetime. */
  distributedUsd: Usd | null;
};

/** Whether a deposit would go through now, by the one rule in `web/lib/math/deposits.ts` (the same union there):
 *  `refused` Hyperliquid would turn it back (deposits off, an internal strategy, a protocol-led vault other than HLP
 *  such as the deprecated Liquidator, whose `allowDeposits` still says true), `closed` the vault is closed, `unknown`
 *  the flags are not read yet (never shown as open). */
export type DepositState = 'open' | 'closed' | 'refused' | 'unknown';
export type DepositReason = 'closed' | 'child' | 'protocolLeader' | 'depositsOff' | 'unread';

export type VaultStatus = {
  state: 'live' | 'stopped' | 'closed' | 'pending';
  /** Hyperliquid's `allowDeposits` (the newest of `vaultDetails` and the node's state snapshot); ours: activated and
   *  not stopped. The flag alone: `depositState` is the verdict. */
  depositsOpen: boolean | null;
  depositState: DepositState;
  depositReason: DepositReason | null;
  stoppedAt: Time | null;
  freshness: Freshness;
};

export type Vault = VaultIdentity & {
  openvaults: OpenVaultFields | null;
  hyperliquid: HyperliquidVaultFields | null;
  now: VaultNow;
  performance: VaultPerformance;
  flows: VaultFlows;
  fees: VaultFees;
  status: VaultStatus;
};

/* ------------------------------------------------------------------------------------------------ rows */

export type Depositor = {
  address: string;
  role: 'depositor' | 'leader' | 'platform';
  /** First and last deposit or withdrawal. */
  since: Time | null;
  lastAt: Time | null;
  putIn: Usd;
  takenOut: Usd;
  /** putIn − takenOut; exact from the node's state for Hyperliquid vaults even while the split is unknown. */
  netUsd: Usd | null;
  /** `ledger`: every deposit and withdrawal on record; `net`: only the net flow is known (shown as putIn or takenOut
   *  with the other side 0); `partial`: some deposits still unnamed; null: nothing known about the flows. */
  flowsSource: 'ledger' | 'net' | 'partial' | null;
  /** Value now: shares × share price (ours) or the equity read from Hyperliquid (a `userVaultEquities` read, the
   *  follower list or the node's state snapshot); null while no source has read it (`valueSource` 'unknown'): such a
   *  wallet is not counted as holding. */
  value: Usd | null;
  valueSource: 'shares' | 'equity' | 'unknown';
  valueAt: Time | null;
  sharesRaw: string | null;
  /** value + takenOut − putIn (null without a value), and the same over putIn. */
  result: Usd | null;
  resultPct: number | null;
  holding: boolean;
  lockedUntil: Time | null;
};

export type ActivityKind =
  | 'deposit'
  | 'withdraw'
  | 'paid'
  | 'fee'
  | 'emergency'
  | 'distribution'
  | 'commission'
  | 'transfer'
  | 'funding'
  | 'action'
  | 'config'
  | 'other';

export type Activity = {
  /** Stable id: `${chain}:${hash}:${type}:${account}`. */
  id: string;
  time: Time;
  kind: ActivityKind;
  /** The source's own name: event name, ledger delta type, CoreWriter action type. */
  type: string;
  chain: 'hyperevm' | 'hypercore';
  account: string | null;
  /** Signed from the vault's side: + money in, − money out; null where the row carries no amount. */
  usd: Usd | null;
  usdRaw: string | null;
  hash: string;
  block: number | null;
  /** HyperCore's refusal text for a CoreWriter action, else null. */
  error: string | null;
  detail: Record<string, unknown>;
};

export type Fill = {
  tid: number;
  time: Time;
  coin: string;
  side: 'B' | 'A';
  px: number;
  sz: number;
  notionalUsd: Usd;
  /** As Hyperliquid writes it: "Open Long", "Close Short", … */
  dir: string;
  closedPnl: Usd;
  fee: Usd;
  feeToken: string | null;
  hash: string | null;
  crossed: boolean;
  startPosition: number | null;
  /** Where the indexer read this row: its own files, a database, or Hyperliquid's public API. */
  source: string | null;
};

export type Funding = { time: Time; coin: string; usdc: Usd; szi: number; rate: number; source: string };
export type FundingDay = { day: Time; usdc: Usd };

export type Position = {
  coin: string;
  dex: string | null;
  asset: number | null;
  size: number;
  entryPx: number;
  positionValue: Usd;
  unrealizedPnl: Usd;
  marginUsed: Usd;
  leverage: number;
  liquidationPx: number | null;
};

/* ----------------------------------------------------------------------------------------------- trades */

export type TradeClass = 'open' | 'close' | 'flip' | 'liquidation' | 'adl' | 'settlement';

/**
 * One trade of a vault: the fills of one coin, side and class that arrived within 60 s of each other (≤ 10 min of
 * span), grouped by `web/lib/math/trades.ts`. Every trade is stored; `large` says whether it passes the rule
 * notional ≥ max($10K, 2 % of the vault's TVL at the time), or liquidates the vault (the default feed shows those).
 */
export type Trade = {
  /** `vault:firstTid`; stable across replays. */
  id: string;
  vault: string;
  vaultName: string | null;
  vaultKind: VaultKind;
  /** First and last fill. */
  time: Time;
  lastTime: Time;
  /** When the row last changed (new slices folded in); the WebSocket watermark. */
  updated: Time;
  coin: string;
  /** null = the main perp dex, else the HIP-3 dex name (the coin's prefix). */
  dex: string | null;
  side: 'B' | 'A';
  /** Hyperliquid's text of the first fill: "Open Long", "Close Short", "Long > Short", "Auto-Deleveraging", … */
  dir: string;
  class: TradeClass;
  sz: number;
  notionalUsd: Usd;
  avgPx: number;
  fills: number;
  /** Σ closedPnl of the fills (Hyperliquid's figure, before fees); null for an open. */
  closedPnl: Usd | null;
  feeUsd: Usd;
  /** The vault's TVL when the row was first stored and the trade's share of it; null while the TVL was unread. */
  tvlUsd: Usd | null;
  fraction: number | null;
  /** Passes the "large" rule (`lib/math/trades.ts` isLargeTrade) with the TVL kept on the row. */
  large: boolean;
  /** Present when any fill was a liquidation fill: whether the vault was the liquidated side, and Hyperliquid's
   *  `method` ("market", "backstop"; the set is not documented). The counterparty is never kept. */
  liquidation: { vaultLiquidated: boolean; method: string | null } | null;
  twap: boolean;
  /** The first fill's transaction hash for the explorer link; null for TWAP fills (hash 0). */
  hash: string | null;
  /** More slices may still be folded in (the burst is open). */
  partial: boolean;
  source: string | null;
};

export type SeriesPoint = { time: Time; value: number };
export type SeriesMetric = 'sharePrice' | 'nav' | 'pnl' | 'tvl';
export type Series = { vault: string; metric: SeriesMetric; cadence: 'raw' | 'hour' | 'day'; points: SeriesPoint[] };

export type PlatformStats = {
  vaults: { total: number; public: number; api: number; hyperliquid: number; stopped: number };
  tvl: Usd;
  depositors: number;
  flows: { hour: FlowWindow; day: FlowWindow; week: FlowWindow };
  newVaults: { day: number; week: number };
  /** Large trades stored in the last 24 h (the Discover feed's footer). */
  trades: { day: number };
};

/** Catch-up progress of one of the node's file trees (`evm_block_and_receipts`, `misc_events_by_block`, `node_fills_by_block`). */
export type CatchUp = {
  /** The hour file being read (`YYYYMMDD`, `0…23`) and the byte offset in it. */
  at: { date: string; hour: number; offset: number } | null;
  /** Bytes between the cursor and the end of the newest file (an estimate refreshed every few seconds). */
  behindBytes: number | null;
  /** The newest line's block time. */
  dataTime: Time | null;
  /** Bytes read since the process started and the recent read rate. */
  readBytes: number;
  bytesPerS: number;
  /** False while the backlog is being read (throttled), true once the tree is tailed live. */
  live: boolean;
};

export type Health = {
  ok: boolean;
  head: { block: number; time: Time } | null;
  lagS: number | null;
  vaults: number;
  hyperliquidVaults: number;
  lastPoll: Record<string, Time | null>;
  counters: Record<string, number>;
  freshness: Freshness;
  /** Per file tree while the node's files are a source; `{}` in the public-endpoint mode. */
  catchUp: Record<string, CatchUp>;
  /** Event-loop delay: the worst and the 99th percentile over the last few seconds, and the worst since start. */
  eventLoop: { maxMs: number; p99Ms: number; maxSinceStartMs: number };
  /** Resident set size in MB (what the service's memory cap counts, less the page cache). */
  rssMb: number;
};

/* -------------------------------------------------------------------------------------- info requests */

export type VaultsSort = 'tvl' | 'return' | 'depositors' | 'created' | 'flow' | 'votw';

/** The ranked panels, from the same rules the site runs (`web/lib/math/ranking.ts`): the vault of the week, Top
 *  this month (six), and the "Choose a leader" sets (eight each). */
export type Rankings = {
  votw: Vault | null;
  topMonth: Vault[];
  choose: { top: Vault[]; steady: Vault[]; skin: Vault[]; fresh: Vault[] };
};
export type Period = 'day' | 'week' | 'month' | 'all';

export type InfoRequest =
  | {
      type: 'vaults';
      kind?: VaultKind[];
      sort?: VaultsSort;
      period?: Period;
      /** Page size, at most 200 (default 100). */
      limit?: number;
      /** Opaque, from the previous answer's `next`: the page starts after that row (sort key, then address). */
      cursor?: string;
      leader?: string;
    }
  | { type: 'vault'; vault: string }
  /** `limit` at most 1000 (default 200); `cursor` opaque from `next` (rows are ranked by value, largest first). */
  | { type: 'depositors'; vault: string; limit?: number; cursor?: string; holding?: boolean }
  /** `cursor` from the previous answer's `next` (exact position); `before` (ms, exclusive) is the older way in. */
  | { type: 'activity'; vault: string; before?: number; cursor?: string; limit?: number; kinds?: ActivityKind[] }
  | { type: 'fills'; vault: string; before?: number; limit?: number }
  | { type: 'funding'; vault: string; from?: number; to?: number; by?: 'hour' | 'day' }
  | { type: 'positions'; vault: string }
  | {
      type: 'series';
      vault: string;
      metric: SeriesMetric;
      cadence?: 'raw' | 'hour' | 'day';
      from?: number;
      to?: number;
    }
  /** Trades newest first: by default the large ones of every vault; `vault` narrows to one, `all` includes every
   *  trade of that vault (not only the large ones). `limit` ≤ 200 (default 50); `cursor` opaque from `next`;
   *  `minUsd`/`minFraction` tighten the rule further; `includePartial` (default true) keeps bursts still open;
   *  `perVault` keeps at most that many rows per vault (default unlimited). */
  | {
      type: 'trades';
      limit?: number;
      cursor?: string;
      vault?: string;
      kind?: VaultKind[];
      all?: boolean;
      minUsd?: Usd;
      minFraction?: number;
      includePartial?: boolean;
      perVault?: number;
    }
  | { type: 'platform' }
  | { type: 'rankings' }
  | { type: 'health' };

export type InfoResponse = {
  vaults: Vault[];
  vault: Vault;
  depositors: Depositor[];
  activity: Activity[];
  fills: Fill[];
  funding: Funding[] | FundingDay[];
  positions: Position[];
  series: Series;
  trades: Trade[];
  platform: PlatformStats;
  rankings: Rankings;
  health: Health;
};

/* ------------------------------------------------------------------------------------------ websocket */

export type Subscription =
  | { type: 'vaults'; kind?: VaultKind[] }
  | { type: 'vault'; vault: string }
  | { type: 'activity'; vault: string }
  | { type: 'fills'; vault: string }
  /** The large trades of every vault, or every trade of one vault (`vault` set: `all` as in the request). */
  | { type: 'trades'; vault?: string; all?: boolean }
  | { type: 'platform' };

export type WsClientMessage =
  | { method: 'subscribe'; subscription: Subscription }
  | { method: 'unsubscribe'; subscription: Subscription }
  | { method: 'ping' };

export type WsServerMessage =
  | { channel: 'subscriptionResponse'; data: { method: 'subscribe' | 'unsubscribe'; subscription: Subscription } }
  | { channel: 'vaults'; kind: 'snapshot' | 'update'; data: Vault[]; asOf: Time }
  | { channel: 'vault'; kind: 'snapshot' | 'update'; data: Vault; asOf: Time }
  | { channel: 'activity'; kind: 'snapshot' | 'update'; vault: string; data: Activity[]; asOf: Time }
  | { channel: 'fills'; kind: 'snapshot' | 'update'; vault: string; data: Fill[]; asOf: Time }
  /** A snapshot of the last 50 rows, then the rows whose `updated` is newer than the last sent (new trades and
   *  partial rows that grew: merge by `id`). */
  | { channel: 'trades'; kind: 'snapshot' | 'update'; vault: string | null; data: Trade[]; asOf: Time }
  | { channel: 'platform'; kind: 'snapshot' | 'update'; data: PlatformStats; asOf: Time }
  | { channel: 'pong' }
  | { channel: 'error'; data: { code: string; message: string } };
