import { BIG_TRADE_MIN_FRACTION, BIG_TRADE_MIN_USD, TRADE_GAP_S, TRADE_SPAN_MAX_S } from './thresholds.ts';

/**
 * Trades out of fills. A **trade** is the run of one account's fills in one coin, one
 * side and one direction class where each fill follows the previous one within `TRADE_GAP_S`, closed after
 * `TRADE_SPAN_MAX_S` of total span whatever follows. One crossing order that fills against many resting orders, a
 * leader's order sent in parts over a few seconds and the slices of a TWAP (30 s apart at least, docs) fall into one
 * row; a $2 M close that Hyperliquid reports as forty $50k fills is one trade.
 *
 * Pure: the indexer groups the fills it ingests with these functions and the site reads the rows, so the two cannot
 * disagree on what a trade is or which trades are "large" (`isLargeTrade`, §3.2). Inputs are fills in the shape of
 * Hyperliquid's `userFills` rows and the node's `node_fills_by_block` lines (knowledge E5): numbers as strings or
 * numbers, `liquidation` present on liquidation fills (its shape is what the live answers show: not on any docs page
 * read), `twapId` null or absent on every sampled fill.
 */

export type TradeClass = 'open' | 'close' | 'flip' | 'liquidation' | 'adl' | 'settlement';

/** A fill as both sources give it; only the fields the grouping reads. */
export type TradeFill = {
  tid: number;
  /** Unix milliseconds. */
  time: number;
  coin: string;
  side: 'B' | 'A';
  px: number | string;
  sz: number | string;
  /** Hyperliquid's text: "Open Long", "Close Short", "Long > Short", "Auto-Deleveraging", "Settlement", … */
  dir: string;
  closedPnl?: number | string | null;
  fee?: number | string | null;
  feeToken?: string | null;
  hash?: string | null;
  startPosition?: number | string | null;
  liquidation?: { liquidatedUser?: string; markPx?: string | number; method?: string } | null;
  twapId?: number | null;
};

/** The figures of one trade, before the vault's TVL is known (that is the store's business: `isLargeTrade`). */
export type TradeFigures = {
  /** The first fill's `tid` (the row's key with the account) and the fill count. */
  firstTid: number;
  fills: number;
  /** First and last fill, unix ms. */
  time: number;
  lastTime: number;
  coin: string;
  /** null = the main perp dex, else the HIP-3 dex name (the coin's `dex:` prefix, P5/H6). */
  dex: string | null;
  side: 'B' | 'A';
  dir: string;
  class: TradeClass;
  sz: number;
  notionalUsd: number;
  avgPx: number;
  /** Σ closedPnl of the fills (Hyperliquid's figure, before fees); null for an open. */
  closedPnl: number | null;
  /** Σ fee of the fills paid in USDC; a fee in another token counts 0 (`feeOther` counts them). */
  feeUsd: number;
  feeOther: number;
  liquidation: { vaultLiquidated: boolean; method: string | null } | null;
  twap: boolean;
  /** The first fill's transaction hash; null for TWAP fills (hash 0, docs) or when the source kept none. */
  hash: string | null;
};

const num = (v: number | string | null | undefined): number => {
  if (v === null || v === undefined || v === '') return 0;
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

const ZERO_HASH = /^0x0+$/;

/**
 * The class of a fill. `dir` is not documented; the values seen live are `Open Long`, `Open Short`, `Close Long`,
 * `Close Short`, `Long > Short`, `Short > Long`, `Auto-Deleveraging`, `Settlement` (§2.1). A liquidation fill where
 * the vault is the liquidated side is `liquidation` whatever its `dir`; `method: backstop` and `Auto-Deleveraging`
 * are `adl`; a vault that bought a liquidated user's position (`method: market`) keeps its `dir`'s class. An unknown
 * `dir` falls back on the sign of `startPosition` and `closedPnl` (§9).
 */
export function classOf(
  fill: Pick<TradeFill, 'dir' | 'liquidation' | 'closedPnl' | 'startPosition'>,
  account: string,
): TradeClass {
  const liq = fill.liquidation;
  if (liq && typeof liq.liquidatedUser === 'string' && liq.liquidatedUser.toLowerCase() === account.toLowerCase())
    return 'liquidation';
  const dir = fill.dir ?? '';
  if (dir === 'Auto-Deleveraging' || liq?.method === 'backstop') return 'adl';
  if (dir === 'Settlement') return 'settlement';
  if (dir.startsWith('Open')) return 'open';
  if (dir.startsWith('Close')) return 'close';
  if (dir.includes('>')) return 'flip';
  if (dir.startsWith('Liquidat')) return 'liquidation';
  return num(fill.closedPnl) !== 0 ? 'close' : 'open';
}

/** The HIP-3 dex of a coin (`xyz:XYZ100` → `xyz`); null for the main dex. */
export const dexOf = (coin: string): string | null => {
  const i = coin.indexOf(':');
  return i > 0 ? coin.slice(0, i) : null;
};

/** A TWAP slice: `twapId` set, or the zero hash ("TWAP fills have a hash of 0", docs). */
export const isTwapFill = (fill: Pick<TradeFill, 'twapId' | 'hash'>): boolean =>
  (fill.twapId !== null && fill.twapId !== undefined) || (typeof fill.hash === 'string' && ZERO_HASH.test(fill.hash));

/**
 * The key a fill is grouped under: coin, side and class; a TWAP's slices (the same `twapId` when the source carries
 * one, else every zero-hash fill of the coin and side) under one key of their own, so a long TWAP is one trade.
 */
export const tradeKeyOf = (fill: TradeFill, account: string): string =>
  isTwapFill(fill)
    ? `${fill.coin}:${fill.side}:twap:${fill.twapId ?? ''}`
    : `${fill.coin}:${fill.side}:${classOf(fill, account)}`;

export type GroupOptions = { gapS?: number; spanMaxS?: number };

/**
 * Whether `fill` continues the burst whose last fill is at `lastTime` and first at `firstTime`: within the gap of the
 * last one and within the span cap of the first. The caller has already matched the key.
 */
export function continuesBurst(
  fill: Pick<TradeFill, 'time'>,
  firstTime: number,
  lastTime: number,
  opts: GroupOptions = {},
  twap = false,
): boolean {
  const gap = (opts.gapS ?? TRADE_GAP_S) * 1000;
  const span = (opts.spanMaxS ?? TRADE_SPAN_MAX_S) * 1000;
  // A TWAP's slices come every 30 s or more for up to days (docs): the gap rule alone bounds them, not the span cap.
  return fill.time >= lastTime && fill.time - lastTime <= gap && (twap || fill.time - firstTime <= span);
}

/**
 * Groups an account's fills into trades: sorted by time (then `tid`), one open burst per key at a time; a fill that
 * does not continue its key's burst closes it and starts a new one. Returns the bursts in the order they started.
 */
export function groupFills<F extends TradeFill>(fills: readonly F[], account: string, opts: GroupOptions = {}): F[][] {
  const sorted = [...fills].sort((a, b) => a.time - b.time || a.tid - b.tid);
  const open = new Map<string, F[]>();
  const out: F[][] = [];
  for (const f of sorted) {
    const key = tradeKeyOf(f, account);
    const burst = open.get(key);
    if (burst && continuesBurst(f, burst[0].time, burst[burst.length - 1].time, opts, isTwapFill(burst[0]))) {
      burst.push(f);
      continue;
    }
    const fresh = [f];
    open.set(key, fresh);
    out.push(fresh);
  }
  return out;
}

/** The figures of one burst (fills of one key, oldest first). */
export function tradeOf(fills: readonly TradeFill[], account: string): TradeFigures {
  if (!fills.length) throw new Error('a trade needs at least one fill');
  const first = fills[0];
  const last = fills[fills.length - 1];
  const cls = classOf(first, account);
  let sz = 0;
  let notional = 0;
  let pnl = 0;
  let fee = 0;
  let feeOther = 0;
  let twap = false;
  let vaultLiquidated = false;
  let liqMethod: string | null = null;
  let sawLiquidation = false;
  for (const f of fills) {
    const s = Math.abs(num(f.sz));
    sz += s;
    notional += s * num(f.px);
    pnl += num(f.closedPnl);
    if (f.feeToken === undefined || f.feeToken === null || f.feeToken === 'USDC') fee += num(f.fee);
    else feeOther++;
    if (isTwapFill(f)) twap = true;
    if (f.liquidation) {
      sawLiquidation = true;
      if (
        typeof f.liquidation.liquidatedUser === 'string' &&
        f.liquidation.liquidatedUser.toLowerCase() === account.toLowerCase()
      )
        vaultLiquidated = true;
      if (f.liquidation.method) liqMethod = f.liquidation.method;
    }
  }
  const hash = typeof first.hash === 'string' && first.hash && !ZERO_HASH.test(first.hash) ? first.hash : null;
  return {
    firstTid: first.tid,
    fills: fills.length,
    time: first.time,
    lastTime: last.time,
    coin: first.coin,
    dex: dexOf(first.coin),
    side: first.side,
    dir: first.dir,
    class: cls,
    sz,
    notionalUsd: notional,
    avgPx: sz > 0 ? notional / sz : 0,
    closedPnl: cls === 'open' ? null : pnl,
    feeUsd: fee,
    feeOther,
    liquidation: sawLiquidation ? { vaultLiquidated, method: liqMethod } : null,
    twap,
    hash,
  };
}

/** notional ÷ TVL, null while the TVL is unknown or not positive. */
export const tradeFraction = (notionalUsd: number, tvlUsd: number | null): number | null =>
  tvlUsd !== null && tvlUsd > 0 ? notionalUsd / tvlUsd : null;

/**
 * The "large" rule (§3.2): notional ≥ max(BIG_TRADE_MIN_USD, BIG_TRADE_MIN_FRACTION × TVL), the TVL being the vault's
 * value at the time; without a TVL the floor alone decides. A trade in which the vault itself is liquidated is large
 * whatever its size.
 */
export function isLargeTrade(trade: Pick<TradeFigures, 'notionalUsd' | 'liquidation'>, tvlUsd: number | null): boolean {
  if (trade.liquidation?.vaultLiquidated) return true;
  const floor =
    tvlUsd !== null && tvlUsd > 0 ? Math.max(BIG_TRADE_MIN_USD, BIG_TRADE_MIN_FRACTION * tvlUsd) : BIG_TRADE_MIN_USD;
  return trade.notionalUsd >= floor;
}
