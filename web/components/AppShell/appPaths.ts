import { usePathname } from '@/i18n/routing';
import type { VaultStats } from '@/lib/vaults/stats';

/** Where a vault page lives: ours under /vault, Hyperliquid's under /hyperliquid. */
export const vaultHref = (vault: Pick<VaultStats, 'address' | 'mode'>) =>
  vault.mode === 'hyperliquid' ? `/hyperliquid/${vault.address}` : `/vault/${vault.address}`;

/** A vault's trading terminal. */
export const terminalHref = (vault: string) => `/vault/${vault}/trade`;

/** The page's path without a trailing slash: the static export (GitHub Pages) serves "/app/", the server "/app". */
export const pagePath = (pathname: string) => pathname.replace(/(.)\/+$/, '$1');

/** The current page's path, the same on every host (see pagePath); compare paths only through this. */
export const usePagePath = () => pagePath(usePathname());
