/**
 * Positions summed and re-marked, one way for the site's hero, the terminal and the indexer's `now.positions`.
 * Notional = Σ |positionValue| (what Hyperliquid's `totalNtlPos` reports); leverage = notional over equity.
 */

export type PositionLike = {
  coin: string;
  size: number;
  entryPx: number;
  positionValue: number;
  unrealizedPnl: number;
  leverage: number;
  /** Hyperliquid's own margin figure for the position (cross margin for cross positions); null where not read. */
  marginUsed?: number | null;
};

export type PositionsSummary = {
  count: number;
  notionalUsd: number;
  unrealizedPnl: number;
  /** Σ marginUsed where the positions carry it, else Σ positionValue / leverage. */
  marginUsed: number;
  long: number;
  short: number;
  coins: string[];
};

export function positionsSummary(positions: readonly PositionLike[]): PositionsSummary {
  const abs = positions.map((p) => Math.abs(p.positionValue));
  const long = positions.filter((p) => p.size > 0).reduce((s, p) => s + Math.abs(p.positionValue), 0);
  const short = positions.filter((p) => p.size < 0).reduce((s, p) => s + Math.abs(p.positionValue), 0);
  return {
    count: positions.length,
    notionalUsd: abs.reduce((s, v) => s + v, 0),
    unrealizedPnl: positions.reduce((s, p) => s + p.unrealizedPnl, 0),
    marginUsed: positions.reduce((s, p) => s + (p.marginUsed ?? marginOf(p)), 0),
    long,
    short,
    coins: [...new Set(positions.map((p) => p.coin))],
  };
}

/** A position's margin from its notional and leverage. */
export const marginOf = (p: Pick<PositionLike, 'positionValue' | 'leverage'>): number =>
  p.leverage > 0 ? Math.abs(p.positionValue) / p.leverage : 0;

/** Gross notional over equity; null without equity. */
export const leverage = (notionalUsd: number, equity: number | null): number | null =>
  equity !== null && equity > 0 ? notionalUsd / equity : null;

/** Margin in use over equity; null without equity. */
export const marginUsage = (marginUsed: number, equity: number | null): number | null =>
  equity !== null && equity > 0 ? marginUsed / equity : null;

/** The position's value and unrealised PnL at a live mark price. */
export function remark(
  p: Pick<PositionLike, 'size' | 'entryPx'>,
  markPx: number,
): { positionValue: number; unrealizedPnl: number } {
  return { positionValue: Math.abs(p.size) * markPx, unrealizedPnl: p.size * (markPx - p.entryPx) };
}

/** Maintenance margin of a position: half the initial margin at the market's maximum leverage. */
export const maintenanceMargin = (positionValue: number, maxLeverage: number): number =>
  maxLeverage > 0 ? Math.abs(positionValue) / (2 * maxLeverage) : 0;
