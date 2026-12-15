/**
 * Below this value (USD) a vault is treated as empty: its share price is cents spread over a handful of shares (for
 * instance after everyone withdrew), so returns are noise and are not shown.
 */
import { EMPTY_VAULT_USD } from '@/lib/config/constants';

export { EMPTY_VAULT_USD };

export const isEmptyVault = (netAssets: bigint | null) =>
  netAssets !== null && netAssets < BigInt(EMPTY_VAULT_USD * 1e6);
