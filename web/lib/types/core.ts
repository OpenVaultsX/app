/** The vault's HyperCore account as the UI shows it, whether read from the Hyperliquid API or the local devnet. */
export type CorePositionView = {
  coin: string;
  /** Signed size in coins. */
  size: number;
  entryPx: number;
  positionValue: number;
  unrealizedPnl: number;
  liquidationPx: number | null;
  leverage: number;
  leverageType: 'cross' | 'isolated';
  markPx: number;
  /** Unrealized PnL over the margin put in. */
  roe: number;
  /** Funding since the position opened, signed as the account sees it (+ received); null where unknown. */
  funding: number | null;
};

export type CoreOrderView = {
  oid: number;
  coin: string;
  side: 'B' | 'A';
  limitPx: string;
  sz: string;
  orderType: string;
  /** Size when placed, before partial fills. */
  origSz: string;
  reduceOnly: boolean;
  /** Placement time in ms; null where unknown (the devnet does not keep it). */
  timestamp: number | null;
  /** Trigger condition of a stop or take-profit order, as Hyperliquid writes it; null for plain limits. */
  trigger: string | null;
  /** Client order id (hex) if the order was placed with one: strict vaults cancel by it. */
  cloid: string | null;
};

export type CoreAccountView = {
  accountValue: number;
  marginUsed: number;
  withdrawable: number;
  exposure: number;
  /** Maintenance margin of the cross account: below it the account is liquidated. */
  maintenanceMargin: number | null;
  positions: CorePositionView[];
  openOrders: CoreOrderView[];
  /** Spot balances; `entryNtl` is Hyperliquid's cost basis in USDC (null on the devnet, which does not keep one). */
  spot: { coin: string; total: number; entryNtl: number | null }[];
};
