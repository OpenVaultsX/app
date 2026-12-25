import type { VaultStats } from '@/lib/vaults/stats';

/** Where a vault page lives: ours under /vault, Hyperliquid's under /hyperliquid. */
export const vaultHref = (vault: Pick<VaultStats, 'address' | 'mode'>) =>
  vault.mode === 'hyperliquid' ? `/hyperliquid/${vault.address}` : `/vault/${vault.address}`;

/** A Public vault's trading terminal. */
export const terminalHref = (vault: string) => `/vault/${vault}/trade`;

/** Pages drawn inside the app shell (sidebar, one wallet control, bottom tabs on phones): the global header and
 *  footer stay off them. A vault's terminal and showcase keep their own frames. */
export function isAppShellPath(pathname: string): boolean {
  return (
    pathname === '/app' ||
    pathname === '/portfolio' ||
    pathname === '/create' ||
    pathname === '/test-cases' ||
    pathname === '/compare' ||
    /^\/vault\/[^/]+\/studio\/?$/.test(pathname) ||
    /^\/vault\/[^/]+\/?$/.test(pathname) ||
    /^\/hyperliquid\/[^/]+\/?$/.test(pathname)
  );
}
