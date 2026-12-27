/**
 * CardSummary: the light, many-vault figures (Discover, sidebar, Compare, Portfolio, Landing). It is VaultStats under
 * the name APP_MAP §0.2 gives it; the two existing adapters (adapters/ours.ts for `public` and `api`,
 * adapters/hyperliquid.ts) are its providers. VaultDetail (detail.ts) carries one as `figures`.
 */
export type { GapField, GapReason, VaultStats as CardSummary } from './stats';
