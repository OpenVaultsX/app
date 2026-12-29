import type { Address } from 'viem';

import { classOf, dexOf } from '@/lib/math/trades';
import type { VaultKind } from '@/lib/vaults/kinds';

import type { Fill, TradeRow } from './model';

/**
 * Raw fills as rows of the trades table (components/Trades/TradesTable), for a vault page without the indexer: one
 * row per fill, its class from Hyperliquid's `dir` (lib/math/trades.classOf), notional = price × size, no share of
 * the vault (that needs the TVL at the time, which only the indexer keeps). A fill without a time (the devnet) gets
 * 0, which the table shows as "—".
 */
export function fillsToTradeRows(fills: readonly Fill[], vault: Address, vaultKind: VaultKind): TradeRow[] {
  return fills.map((f, i) => {
    const ms = f.time ?? 0;
    const time = Math.floor(ms / 1000);
    const cls = classOf(
      {
        dir: f.dir,
        closedPnl: f.closedPnl,
        liquidation: f.liquidation ? { liquidatedUser: vault } : null,
      },
      vault,
    );
    return {
      id: f.hash ? `${f.hash}:${f.coin}:${i}` : `${ms}:${f.coin}:${i}`,
      vault,
      vaultName: null,
      vaultKind,
      time,
      lastTime: time,
      updatedMs: ms,
      coin: f.coin,
      dex: dexOf(f.coin),
      side: f.side,
      dir: f.dir,
      class: cls,
      sz: f.sz,
      notionalUsd: f.px * f.sz,
      avgPx: f.px,
      fills: 1,
      closedPnl: cls === 'open' ? null : f.closedPnl,
      feeUsd: f.fee ?? 0,
      tvlUsd: null,
      fraction: null,
      large: false,
      liquidation: f.liquidation ? { vaultLiquidated: true, method: null } : null,
      twap: false,
      hash: f.hash,
      partial: false,
    };
  });
}
