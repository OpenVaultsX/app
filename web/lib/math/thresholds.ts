/**
 * Every threshold and window the site and the indexer share. Pure constants: `web/lib/math/**` has no React, no
 * Next, no `@/` alias and no environment; the indexer imports these files by relative path the way it imports the
 * generated ABIs.
 */

export const HOUR = 3_600;
export const DAY = 86_400;
export const WEEK = 7 * DAY;
/** The month every ranking is measured over: 30 days. */
export const MONTH_DAYS = 30;
export const MONTH = MONTH_DAYS * DAY;
export const YEAR = 365 * DAY;

/** The periods a return or a flow is measured over; `all` is the whole record. */
export type Period = 'day' | 'week' | 'month' | 'all';
export const PERIODS: readonly Period[] = ['day', 'week', 'month', 'all'];
/** Length of each period in seconds (null: the whole record) and in whole days of record a vault needs first. */
export const PERIOD_SECONDS: Record<Period, number | null> = { day: DAY, week: WEEK, month: MONTH, all: null };
export const PERIOD_DAYS: Record<Period, number> = { day: 1, week: 7, month: MONTH_DAYS, all: 0 };

/** HYPE on the account's spot balance below which Core→EVM transfers would be paid in USDC (W10). */
export const GAS_LOW_HYPE = 0.001;
/** Within this many days of expiry an API key is "expiring" (Hyperliquid API wallets live at most 180 days, X14). */
export const KEY_WARN_DAYS = 14;
export const KEY_WARN_S = KEY_WARN_DAYS * DAY;

/** Least value in a vault before it can be vault of the week or top this month. */
export const RANKED_MIN_TVL = 10_000;
/** Days of record a vault needs before it can be vault of the week. */
export const VOTW_MIN_DAYS = 90;
/** Fall-from-peak floor in the vault-of-the-week score: return ÷ max(30-day drawdown, this). */
export const VOTW_MIN_DRAWDOWN = 0.05;
/** The "New" list: vaults with at least this many days of record (a day-old price is noise), youngest first. */
export const FRESH_MIN_DAYS = 7;

/** Risk level steps on the worst fall from a peak: under 5 % low, under 12 % medium, under 25 % high, else very high. */
export const RISK_STEPS = [0.05, 0.12, 0.25] as const;

/** A depositor "holds" above this value (USD) or this many shares. */
export const HOLDING_MIN_USD = 0.01;
export const HOLDING_MIN_SHARES = 1e-9;

/** A sparkline is thinned to at most this many points. */
export const SERIES_MAX_POINTS = 400;

/** A trade (lib/math/trades.ts) is a burst of one account's fills in one coin, side and class: fills at most this
 *  many seconds apart belong together, and a burst is closed once it spans more than TRADE_SPAN_MAX_S whatever follows. */
export const TRADE_GAP_S = 60;
export const TRADE_SPAN_MAX_S = 600;
/** A trade is "large" when its notional is at least this many USD and at least this fraction of the vault's TVL at the
 *  time; a trade that liquidates the vault is always large. */
export const BIG_TRADE_MIN_USD = 10_000;
export const BIG_TRADE_MIN_FRACTION = 0.02;
