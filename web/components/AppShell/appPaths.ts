import { usePathname } from '@/i18n/routing';
import type { VaultStats } from '@/lib/vaults/stats';

/** Where a vault page lives: ours under /vault, Hyperliquid's under /hyperliquid. */
export const vaultHref = (vault: Pick<VaultStats, 'address' | 'mode'>) =>
  vault.mode === 'hyperliquid' ? `/hyperliquid/${vault.address}` : `/vault/${vault.address}`;

/** A Public vault's trading terminal. */
export const terminalHref = (vault: string) => `/vault/${vault}/trade`;

/** Pages drawn inside the app shell (sidebar, one wallet control, bottom tabs on phones): the global header and
 *  footer stay off them. A vault's terminal and showcase keep their own frames. */
/** The page's path without a trailing slash: the static export (GitHub Pages) serves "/app/", the server "/app". */
export const pagePath = (pathname: string) => pathname.replace(/(.)\/+$/, '$1');

/** The current page's path, the same on every host (see pagePath); compare paths only through this. */
export const usePagePath = () => pagePath(usePathname());

export function isAppShellPath(pathname: string): boolean {
  const path = pagePath(pathname);
  return APP_SHELL_PAGES.has(path) || /^\/vault\/[^/]+(\/studio)?$/.test(path) || /^\/hyperliquid\/[^/]+$/.test(path);
}

const APP_SHELL_PAGES = new Set(['/app', '/portfolio', '/create', '/test-cases', '/compare']);
