/**
 * Hyperliquid's `clearinghouseState` read once, into one shape both packages build their views from: the indexer's
 * `DexState` (poller.ts) and the site's `PerDexView` (lib/vaults/sources/account.ts). The input is the API's answer
 * (strings for every number), structurally typed so neither package depends on the other's client library.
 */

export type ClearinghouseLike = {
  marginSummary: { accountValue: string | number; totalMarginUsed: string | number; totalNtlPos: string | number };
  crossMaintenanceMarginUsed?: string | number;
  withdrawable: string | number;
  assetPositions: readonly {
    position: {
      coin: string;
      szi: string | number;
      entryPx: string | number | null;
      positionValue: string | number;
      unrealizedPnl: string | number;
      marginUsed?: string | number;
      returnOnEquity?: string | number;
      liquidationPx: string | number | null;
      leverage?: { type: string; value: number } | null;
      cumFunding?: { sinceOpen: string | number } | null;
    };
  }[];
};

export type ParsedPosition = {
  coin: string;
  size: number;
  entryPx: number;
  positionValue: number;
  unrealizedPnl: number;
  /** Hyperliquid's margin figure for the position. */
  marginUsed: number;
  leverage: number;
  leverageType: 'cross' | 'isolated';
  liquidationPx: number | null;
  /** positionValue / |size|. */
  markPx: number;
  roe: number;
  /** Funding received since open (Hyperliquid reports paid as positive; this is the negative). */
  funding: number | null;
};

export type ParsedClearinghouse = {
  accountValue: number;
  marginUsed: number;
  withdrawable: number;
  /** Σ |positionValue|, as the API's `totalNtlPos`. */
  notional: number;
  maintenanceMargin: number | null;
  positions: ParsedPosition[];
};

const n = (v: string | number | null | undefined): number => (v === null || v === undefined ? 0 : Number(v));

/** Every field the UI and the indexer read; `withEmpty` keeps zero-size positions (the indexer stores them). */
export function parseClearinghouse(chs: ClearinghouseLike, opts: { withEmpty?: boolean } = {}): ParsedClearinghouse {
  const positions = chs.assetPositions
    .filter(({ position }) => opts.withEmpty || n(position.szi) !== 0)
    .map(({ position: p }): ParsedPosition => {
      const size = n(p.szi);
      const positionValue = n(p.positionValue);
      return {
        coin: p.coin,
        size,
        entryPx: n(p.entryPx),
        positionValue,
        unrealizedPnl: n(p.unrealizedPnl),
        marginUsed: n(p.marginUsed),
        leverage: p.leverage?.value ?? 0,
        leverageType: p.leverage?.type === 'isolated' ? 'isolated' : 'cross',
        liquidationPx: p.liquidationPx === null || p.liquidationPx === undefined ? null : n(p.liquidationPx),
        markPx: size !== 0 ? positionValue / Math.abs(size) : n(p.entryPx),
        roe: n(p.returnOnEquity),
        funding: p.cumFunding ? -n(p.cumFunding.sinceOpen) : null,
      };
    });
  return {
    accountValue: n(chs.marginSummary.accountValue),
    marginUsed: n(chs.marginSummary.totalMarginUsed),
    withdrawable: n(chs.withdrawable),
    notional: n(chs.marginSummary.totalNtlPos),
    maintenanceMargin: chs.crossMaintenanceMarginUsed === undefined ? null : n(chs.crossMaintenanceMarginUsed),
    positions,
  };
}
