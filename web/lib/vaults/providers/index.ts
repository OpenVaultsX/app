export { apiProvider } from './api';
export { hyperliquidProvider } from './hyperliquid';
export { enrichDetail, indexer, type IndexedVault, type IndexerSource } from './indexer';
export { publicProvider } from './public';
export type { HyperliquidDetailInput, OurDetailInput, VaultProvider } from './types';

import { apiProvider } from './api';
import { publicProvider } from './public';

/** The provider of one of our vaults by kind. */
export const ourProvider = (kind: 'public' | 'api') => (kind === 'public' ? publicProvider : apiProvider);
