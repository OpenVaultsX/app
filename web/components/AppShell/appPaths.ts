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
