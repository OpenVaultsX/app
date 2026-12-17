/**
 * The devnet's simulated exchange (LocalCore) logs only the size and price of each fill. Replaying the fills in order
 * with the same position arithmetic as LocalCore gives what Hyperliquid's userFills reports: the direction (Open Long,
 * Close Short, Long > Short), the PnL realized at the average entry, and the fee.
 */

/**
 * One fill or liquidation as logged, oldest first. Sizes are signed coins (+ buy, − sell). Spot fills (`feePct` set)
 * are plain Buy and Sell at that fee: no position, no realized PnL, and a liquidation leaves them alone.
 */
export type RawFill =
  | { kind: 'fill'; key: string; coin: string; delta: number; px: number; maker: boolean; feePct?: number }
  /** Every open position of the account closed at the mark: `px` is that coin's mark price at the time. */
  | { kind: 'liquidation'; key: string; coin: string; px: number };

export type ReplayedFill = {
  key: string;
  coin: string;
  side: 'B' | 'A';
  px: number;
  sz: number;
  dir: string;
  closedPnl: number;
  /** Exchange fee at the taker or maker rate; null for liquidations (the devnet charges none). */
  fee: number | null;
  liquidation: boolean;
};

type Position = { szi: number; entryNtl: number };

/** Direction label as Hyperliquid writes it. */
export function direction(before: number, delta: number): string {
  const after = before + delta;
  if (before === 0 || Math.sign(before) === Math.sign(delta)) return delta > 0 ? 'Open Long' : 'Open Short';
  if (Math.abs(delta) <= Math.abs(before) || after === 0) return before > 0 ? 'Close Long' : 'Close Short';
  return before > 0 ? 'Long > Short' : 'Short > Long';
}

/** Moves a position by `delta` at `px` and returns the PnL realized on the part that was closed. */
function apply(position: Position, delta: number, px: number): number {
  const { szi } = position;
  const next = szi + delta;
  let pnl = 0;
  if (szi !== 0 && Math.sign(szi) !== Math.sign(delta)) {
    const closed = Math.min(Math.abs(delta), Math.abs(szi));
    const entryClosed = (position.entryNtl * closed) / Math.abs(szi);
    const exit = closed * px;
    pnl = szi > 0 ? exit - entryClosed : entryClosed - exit;
    position.entryNtl -= entryClosed;
    if (Math.abs(delta) > Math.abs(szi)) position.entryNtl = Math.abs(next) * px;
  } else {
    position.entryNtl += Math.abs(delta) * px;
  }
  position.szi = Math.abs(next) < 1e-12 ? 0 : next;
  if (position.szi === 0) position.entryNtl = 0;
  return pnl;
}

/** Replays `raw` (oldest first) and returns the fills newest first. Fee rates are in percent of notional. */
export function replayFills(raw: RawFill[], takerPct: number, makerPct: number): ReplayedFill[] {
  const positions = new Map<string, Position>();
  const out: ReplayedFill[] = [];
  for (const item of raw) {
    if (item.kind === 'fill' && item.feePct !== undefined) {
      out.push({
        key: item.key,
        coin: item.coin,
        side: item.delta > 0 ? 'B' : 'A',
        px: item.px,
        sz: Math.abs(item.delta),
        dir: item.delta > 0 ? 'Buy' : 'Sell',
        closedPnl: 0,
        fee: (Math.abs(item.delta) * item.px * item.feePct) / 100,
        liquidation: false,
      });
      continue;
    }
    const position = positions.get(item.coin) ?? { szi: 0, entryNtl: 0 };
    positions.set(item.coin, position);
    if (item.kind === 'liquidation') {
      if (position.szi === 0) continue;
      const delta = -position.szi;
      const dir = `Liquidation: ${direction(position.szi, delta)}`;
      const closedPnl = apply(position, delta, item.px);
      out.push({
        key: item.key,
        coin: item.coin,
        side: delta > 0 ? 'B' : 'A',
        px: item.px,
        sz: Math.abs(delta),
        dir,
        closedPnl,
        fee: null,
        liquidation: true,
      });
      continue;
    }
    const dir = direction(position.szi, item.delta);
    const closedPnl = apply(position, item.delta, item.px);
    const notional = Math.abs(item.delta) * item.px;
    out.push({
      key: item.key,
      coin: item.coin,
      side: item.delta > 0 ? 'B' : 'A',
      px: item.px,
      sz: Math.abs(item.delta),
      dir,
      closedPnl,
      fee: (notional * (item.maker ? makerPct : takerPct)) / 100,
      liquidation: false,
    });
  }
  return out.reverse();
}

/** Coins with an open position after `raw`: a liquidation closes exactly these. */
export function openCoins(raw: RawFill[]): string[] {
  const size = new Map<string, number>();
  for (const item of raw) {
    if (item.kind === 'fill' && item.feePct !== undefined) continue;
    if (item.kind === 'fill') size.set(item.coin, (size.get(item.coin) ?? 0) + item.delta);
    else size.set(item.coin, 0);
  }
  return [...size].filter(([, s]) => Math.abs(s) > 1e-12).map(([coin]) => coin);
}
