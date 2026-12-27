import { TradingMode } from '@/lib/types/vault';

import type { VaultMode } from './stats';

/**
 * The three kinds of vault on the site (docs/design/APP_MAP.md): Hyperliquid's own vaults, our Strict vaults (`public`:
 * every order goes through the contract) and our Agent vaults (`api`: the leader's API key trades the account). One
 * provider per kind (lib/vaults/providers) turns the raw reads into the common types the components render.
 */
export type VaultKind = VaultMode;

/** The kind of one of our vaults, from its trading mode. */
export const kindOfMode = (mode: TradingMode | number): Exclude<VaultKind, 'hyperliquid'> =>
  mode === TradingMode.Strict ? 'public' : 'api';
