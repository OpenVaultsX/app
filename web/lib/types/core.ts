/** The vault's HyperCore account as the UI shows it, whether read from the Hyperliquid API or the local devnet. */
export type CorePositionView = {
  /** Hyperliquid's coin key: "BTC" on the main dex, "xyz:XYZ100" on a HIP-3 dex. */
  coin: string;
  /** The HIP-3 dex the position is on (its short name, "xyz"); null or absent on the main dex. */
  dex?: string | null;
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
  /** Trigger price of a stop or take-profit order; null for plain limits. */
  triggerPx: number | null;
  /** A TP/SL that follows the position's size (Hyperliquid's `isPositionTpsl`); false for fixed-size ones. */
  positionTpsl: boolean;
  /** Client order id (hex) if the order was placed with one: strict vaults cancel by it. */
  cloid: string | null;
};

/** One perp dex of the account (Hyperliquid keeps a separate margin balance per dex). */
export type PerDexView = {
  /** Short dex name ("xyz"); null for the main dex. */
  dex: string | null;
  accountValue: number;
  marginUsed: number;
  withdrawable: number;
  /** Open notional on this dex. */
  exposure: number;
  maintenanceMargin: number | null;
  positions: CorePositionView[];
  openOrders: CoreOrderView[];
};

export type CoreAccountView = {
  /** Main perp dex: account value, margin, withdrawable and maintenance margin (the terminal's account panel). */
  accountValue: number;
  marginUsed: number;
  withdrawable: number;
  /** Open notional on every dex read (main and HIP-3). */
  exposure: number;
  /** Maintenance margin of the cross account: below it the account is liquidated. */
  maintenanceMargin: number | null;
  /** Positions and resting orders of every dex read, main dex first. */
  positions: CorePositionView[];
  openOrders: CoreOrderView[];
  /** Each perp dex read on its own (Hyperliquid only; absent on the devnet). */
  dexes?: PerDexView[];
  /** Spot balances: the token's index (what OpenVault.lists' tracked spots name), the balance in whole tokens, and
   *  `entryNtl`, Hyperliquid's cost basis in USDC (null on the devnet, which does not keep one). */
  spot: { coin: string; token: number; total: number; entryNtl: number | null }[];
};
