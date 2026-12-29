/**
 * The data layer's public surface (docs/design/APP_MAP.md "Data sources"). Components and page hooks import from
 * here only: the entity hooks, the domain models, the functions that put a record into the figures, and which sources
 * this deployment has. The sources themselves (indexer/, direct/) and the indexer's model stay behind it; a test
 * (imports.test.ts) keeps it that way.
 */

export {
  enrichDetail,
  holderResultsOf,
  holderRowsOf,
  statsOf,
  withHlRecord,
  withRecord,
  type HolderRow,
} from './apply';
export { directPathEnabled } from './gate';
export { capPerVault } from './trades';
export { fillsToTradeRows } from './fills';
export { configuredSources } from './entities';
export {
  DEPOSITOR_PAGE,
  useActivity,
  useAllDepositors,
  useDepositors,
  useFills,
  useFunding,
  useHoldingRows,
  usePlatform,
  usePositions,
  useSeries,
  useTrades,
  useVault,
  useVaults,
  type EntityState,
  type PagedState,
  type TradesState,
} from './hooks';
export type {
  ActivityItem,
  DepositorFigures,
  DepositorRow,
  Fill,
  FundingRow,
  HyperliquidLedger,
  PlatformSummary,
  PositionRow,
  Series,
  SeriesMetric,
  TradeRow,
  VaultAction,
  VaultAlert,
  VaultFigures,
  VaultFlows,
  VaultMoney,
  VaultMoneyRow,
  VaultQueueItem,
  VaultRecord,
  VaultRef,
} from './model';
export type { Attempt, EntityName, Outcome, SourceId } from './protocol';
