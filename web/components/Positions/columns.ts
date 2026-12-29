/**
 * The columns of the account tables, in order, by the message key of their header (`Positions` and `Orders`
 * namespaces); a page's `extra` columns follow them. Two looks: the vault pages' data table, and the terminal's
 * dense table as Hyperliquid lays it out, every figure on one line, no share meter and no sorting.
 */
export type TableVariant = 'page' | 'terminal';

export const POSITION_COLUMNS = {
  page: ['market', 'size', 'notional', 'share', 'entry', 'mark', 'liquidation', 'margin', 'funding', 'pnl'],
  terminal: ['coin', 'size', 'value', 'entryPrice', 'markPrice', 'pnlRoe', 'liquidation', 'margin', 'funding'],
} as const satisfies Record<TableVariant, readonly string[]>;

export const ORDER_COLUMNS = {
  page: ['market', 'direction', 'size', 'value', 'price'],
  terminal: ['time', 'type', 'coin', 'direction', 'size', 'origSize', 'value', 'price', 'reduceOnly', 'trigger'],
} as const satisfies Record<TableVariant, readonly string[]>;
