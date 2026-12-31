import type { Address } from 'viem';

import { holderResults as mathHolderResults, type HolderResult as MathHolderResult } from '@/lib/math/depositors';
import type { DepositReason, DepositState } from '@/lib/math/deposits';
import type { FlowRow } from '@/lib/math/flows';
import type { Rankable } from '@/lib/math/ranking';
import { DAY, WEEK } from '@/lib/math/thresholds';
import { usdcToNumber } from '@/lib/math/units';

export { DAY, WEEK };
export { depositorFigures } from '@/lib/math/depositors';

/**
 * Every vault statistic the app shows (Discover, the sidebar, the vault page, the portfolio, compare) has this one
 * shape, whichever source the vault comes from. With a healthy indexer every field comes from its `vaults` answer
 * (lib/data `statsOf`); without one, each source has an adapter that fills it (lib/vaults/adapters/ours.ts from
 * on-chain reads and the vault's event log, lib/vaults/adapters/hyperliquid.ts from Hyperliquid's stats file and
 * vaultDetails). The figures themselves are computed once, in `lib/math` (the indexer imports the same files). A
 * figure a source cannot give is null, never another number in its place, and `gaps` says why, so the page can show
 * the reason next to "—". Fractions are 0.05 for 5%; USD as numbers.
 */
export type VaultMode = 'public' | 'api' | 'hyperliquid';

/** What the leader wrote about the vault in VaultProfileRegistry (their text, never a figure). */
export type LeaderProfile = {
  name: string;
  headline: string;
  pitch: string;
  /** An https:// or gateway address the browser can load, or null (the ink stands in). */
  avatar: string | null;
  accent: number;
};

/** Why a figure is null. 'loading': asked for, not answered yet; 'unavailable': the source did not answer;
 *  'noRecord': too little history to measure; the rest are limits of Hyperliquid's API (see `gapHint`). */
export type GapReason = 'loading' | 'unavailable' | 'noRecord' | 'hlNoShares' | 'hlNotGiven' | 'hlCapped';

/** The figures that can carry a gap reason. */
export type GapField =
  | 'sharePrice'
  | 'day'
  | 'week'
  | 'month'
  | 'sinceLaunch'
  | 'maxDrawdown'
  | 'monthDrawdown'
  | 'ageDays'
  | 'leaderStake'
  | 'depositors'
  | 'inProfit'
  | 'medianResult'
  | 'feeBps'
  | 'lockupSeconds'
  | 'flowDay'
  | 'history';

export type VaultStats = {
  address: Address;
  name: string;
  leader: Address;
  mode: VaultMode;
  /** Hyperliquid's `relationship.type` ('parent' for HLP, 'normal' for a leader's vault); null for ours. */
  relationship?: string | null;
  stopped: boolean;
  /** Ours, public: a draft its leader has not started (`draft()`). Kept only for its leader's own lists; Discover
   *  and the ranked lists leave it out. */
  draft?: boolean;
  /** A deposit would be refused now. Ours: the contract (stopped, or the leader at their minimum share).
   *  Hyperliquid: `allowDeposits` is false. Only a flag: `depositState` is the verdict every Deposit control reads. */
  depositsClosed: boolean;
  /** Whether a deposit goes through now (`lib/math/deposits`): `open`, `closed`, `refused` (deposits off, an internal
   *  strategy, a deprecated protocol vault), `unknown` while the flags are not read (shown disabled, never open). */
  depositState: DepositState;
  depositReason: DepositReason | null;
  /** USD. Ours: `netAssets`. Hyperliquid: the vault's account value (a parent's own plus its children's). */
  tvl: number;
  /** USDC per share. Hyperliquid: null ('hlNoShares'), its vaults keep equity per depositor. */
  sharePrice: number | null;
  /** Returns over the last 24 hours and 7 days: `math/returns` on `history`, the same time-weighted definition as
   *  `month` and `sinceLaunch`, for every kind of vault. Null when the record is shorter than the window. */
  day?: number | null;
  week?: number | null;
  /** 30-day return of the time-weighted line (ours: the exact share price; Hyperliquid: the PnL index). */
  month: number | null;
  /** Change since the first record. */
  sinceLaunch: number | null;
  /** Largest fall from a peak over the whole record, positive. */
  maxDrawdown: number | null;
  /** Largest fall from a peak over the last 30 days of `history` (what the vault of the week is scored on). */
  monthDrawdown?: number | null;
  /** Unix seconds of creation, and whole days since. */
  createdAt: number | null;
  ageDays: number | null;
  /** The leader's own part of the vault (0..1) and its USD value. Hyperliquid: vaultDetails `leaderFraction`. */
  leaderStake: number | null;
  leaderStakeUsd: number | null;
  /** People with money in, the leader not counted. Hyperliquid without the indexer: vaultDetails `followers` with
   *  equity above zero, less its "Leader" entry; the list stops at 100 entries, so then `depositorsCapped`. */
  depositors: number | null;
  depositorsCapped?: boolean;
  /** Share of those depositors whose result is positive (null while the list is capped or partial). */
  inProfit?: number | null;
  /** Median depositor result (fraction of what they put in). */
  medianResult?: number | null;
  /** Performance fee in bps. Hyperliquid: vaultDetails `leaderCommission` (HLP: 0). */
  feeBps: number | null;
  /** Lock-up after each deposit, seconds. Hyperliquid: 4 days for HLP, 1 day for leaders' vaults (knowledge V1). */
  lockupSeconds: number | null;
  /** Markets listed at creation (labels); null when the vault does not list them (API and Hyperliquid vaults). */
  markets: string[] | null;
  /** Public vaults: most perp notional of all positions together, in bps of the NAV (≥ 500_000: no cap). */
  exposureCapBps: number | null;
  /** Ours: share price through time. Hyperliquid: the PnL index (math/portfolio). Oldest first. */
  history: { time: number; value: number }[];
  /** Net USD in (deposits − withdrawals, the seed not counted) over the last 24 hours. */
  flowDay: number | null;
  /** Trading PnL over the last 30 days, USD (`portfolio`); null where not read. */
  pnlMonth?: number | null;
  /** What the leader has earned, lifetime, USD. */
  leaderEarnedUsd?: number | null;
  /** The vault-of-the-week score when eligible (math/ranking `votwOf`), else null. */
  votw?: number | null;
  /** USD the connected wallet has in it. */
  mine?: number;
  /** The leader's showcase text; null when they wrote none (or for Hyperliquid vaults). */
  profile?: LeaderProfile | null;
  /** A mainnet test-case vault (lib/config/testCases.ts): listed under Test cases, not in Discover. */
  testCase?: boolean;
  /** Why a null figure above is null. */
  gaps?: Partial<Record<GapField, GapReason>>;
};

/** The reason `field` is null, when the adapter gave one and the figure really is missing. */
export function gapOf(vault: Pick<VaultStats, 'gaps'> & Partial<VaultStats>, field: GapField): GapReason | undefined {
  const value = vault[field];
  const missing = value === null || value === undefined || (Array.isArray(value) && value.length < 2);
  return missing ? vault.gaps?.[field] : undefined;
}

/** The leader as cards show them: the profile's name, else the short address. */
export function leaderLabel(vault: Pick<VaultStats, 'leader' | 'profile'>, short: (address: string) => string): string {
  const name = vault.profile?.name.trim();
  return name ? name : short(vault.leader);
}

/** A VaultStats as the ranking rules read it (math/ranking `Rankable`): the kind, Hyperliquid's relationship, and the
 *  figures the rules weigh; a mainnet test case is excluded from every ranking. */
export const rankableOf = (v: VaultStats): Rankable => ({
  address: v.address,
  kind: v.mode,
  relationship: v.relationship ?? null,
  stopped: v.stopped,
  excluded: v.testCase,
  depositState: v.depositState,
  tvl: v.tvl,
  ageDays: v.ageDays,
  week: v.week ?? null,
  month: v.month,
  monthDrawdown: v.monthDrawdown ?? null,
  maxDrawdown: v.maxDrawdown,
  leaderStake: v.leaderStake,
});

/** One holder at the end of the history (math/depositors), with the account typed as an address. */
export type HolderResult = Omit<MathHolderResult, 'account'> & { account: Address };

/** Every holder's result at `price` (math/depositors `holderResults`). */
export const holderResults = (...args: Parameters<typeof mathHolderResults>): HolderResult[] =>
  mathHolderResults(...args) as HolderResult[];

/** The vault's own feed rows (seed, deposits, withdrawals; USDC with 6 decimals) as the flow rows math/flows sums. */
export function flowRowsOf(activity: readonly { kind: string; time: number; amount: bigint }[]): FlowRow[] {
  return activity.flatMap((item) => {
    const kind =
      item.kind === 'deposit' ? 'in' : item.kind === 'withdrawal' ? 'out' : item.kind === 'seed' ? 'seed' : null;
    return kind ? [{ time: item.time, usd: usdcToNumber(item.amount), kind }] : [];
  });
}
