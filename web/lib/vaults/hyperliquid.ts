import { bpsOfFraction } from '@/lib/math/fees';
import { lineFigures } from '@/lib/math/figures';
import { lastAccountValue, pnlIndex, type PortfolioPeriod } from '@/lib/math/portfolio';
import type { Point } from '@/lib/math/series';
import { DAY } from '@/lib/math/thresholds';

/**
 * Hyperliquid's own vaults: the figures of a vaultDetails answer (info API, one call per vault: the portfolio history,
 * followers, leader share and commission, whether deposits are open) on VaultStats' definitions, and the rules of
 * its vaults (the lock-up, the follower cap). Pure: `lib/math` over the answer, the same functions the indexer runs.
 * The VaultStats of such a vault is built in lib/data/direct/stats.ts.
 */

/** vaultDetails lists at most this many followers, its "Leader" entry included (live reads, knowledge V14). */
export const FOLLOWERS_CAP = 100;

/** The parts of vaultDetails the adapter reads. */
export type HyperliquidDetailsInput = {
  apr: number;
  portfolio: [string, PortfolioPeriod][];
  followers: readonly { user: string; vaultEquity: string; allTimePnl: string }[];
  leaderFraction: number;
  leaderCommission: number;
  allowDeposits: boolean;
  /** Absent in older fixtures: read as not known. */
  isClosed?: boolean;
};

/** What vaultDetails adds to a vault's stats-file row. */
export type HyperliquidDetailFigures = {
  /** The PnL index (math/portfolio `pnlIndex`), oldest first: the line the vault page charts. */
  history: Point[];
  /** USD: the latest account value in the portfolio history. */
  tvl: number;
  /** Time-weighted returns of the PnL index over the last 24 hours, 7 days and 30 days (math/returns). */
  day: number | null;
  week: number | null;
  month: number | null;
  /** Hyperliquid's own APR (`vaultDetails.apr`), kept only as a secondary figure for the vault page. */
  apr: number | null;
  sinceLaunch: number | null;
  maxDrawdown: number | null;
  monthDrawdown: number | null;
  depositors: number;
  depositorsCapped: boolean;
  /** Null when the follower list is capped (the 100 listed are the largest, not a fair sample). */
  inProfit: number | null;
  leaderStake: number;
  feeBps: number;
  depositsClosed: boolean;
  /** The flags as vaultDetails gave them (`math/deposits` reads them beside the leader and the relationship). */
  allowDeposits: boolean;
  isClosed: boolean | null;
};

/** Hyperliquid's lock-up after each deposit: 4 days for HLP (the only 'parent' vault), 1 day for leaders' vaults
 *  (knowledge V1; every follower's `lockupUntil − vaultEntryTime` is at least that, V14). */
export const hyperliquidLockupSeconds = (relationship: 'normal' | 'parent' | 'child' | string) =>
  (relationship === 'parent' ? 4 : 1) * DAY;

/** Followers who have money in, the leader's own entry left out. */
const depositorsOf = (followers: HyperliquidDetailsInput['followers']) =>
  followers.filter((f) => f.user !== 'Leader' && Number(f.vaultEquity) > 0);

/** Every figure vaultDetails gives, on VaultStats' definitions. */
export function hyperliquidDetailFigures(details: HyperliquidDetailsInput): HyperliquidDetailFigures {
  const history = pnlIndex(details.portfolio);
  const figures = lineFigures(history);
  const listed = depositorsOf(details.followers);
  const capped = details.followers.length >= FOLLOWERS_CAP;
  return {
    history,
    // The vault as Hyperliquid reports it (`allTime`: a parent's children included, B1), else the perp account's own.
    tvl: lastAccountValue(details.portfolio, ['allTime', 'perpAllTime']) ?? 0,
    day: figures.day,
    week: figures.week,
    month: figures.month,
    apr: Number.isFinite(details.apr) ? details.apr : null,
    sinceLaunch: figures.all,
    maxDrawdown: figures.maxDrawdown,
    monthDrawdown: figures.monthDrawdown,
    depositors: listed.length,
    depositorsCapped: capped,
    inProfit:
      capped || listed.length === 0 ? null : listed.filter((f) => Number(f.allTimePnl) > 0).length / listed.length,
    leaderStake: details.leaderFraction,
    feeBps: bpsOfFraction(details.leaderCommission),
    depositsClosed: !details.allowDeposits,
    allowDeposits: details.allowDeposits,
    isClosed: typeof details.isClosed === 'boolean' ? details.isClosed : null,
  };
}
