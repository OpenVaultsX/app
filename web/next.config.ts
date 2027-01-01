import type { NextConfig } from 'next';
import createNextIntlPlugin from 'next-intl/plugin';
import path from 'path';

import { securityHeaders } from './lib/security/csp.ts';

// STATIC_EXPORT=1 builds a static site for GitHub Pages (scripts/build-pages.mjs): no server, the pages live under
// NEXT_PUBLIC_BASE_PATH (the repository's name) and every URL carries its locale.
const staticExport = process.env.STATIC_EXPORT === '1';

const nextConfig: NextConfig = {
  output: staticExport ? 'export' : 'standalone',
  // `*.server.ts` is a route only where a server runs it: the static export leaves out the pictures drawn per vault
  // (app/og/[file]/route.server.ts), its pages show the site's picture.
  pageExtensions: staticExport ? ['tsx', 'ts'] : ['tsx', 'ts', 'server.ts'],
  basePath: staticExport ? process.env.NEXT_PUBLIC_BASE_PATH || '' : '',
  images: { unoptimized: staticExport },
  agentRules: false,
  trailingSlash: staticExport,
  sassOptions: {
    includePaths: [path.resolve('./')],
  },
  // The fixed security headers of every response (lib/security/csp.ts). The Content-Security-Policy itself carries a
  // per-request nonce and is set in proxy.ts; the static export writes it as a <meta> (scripts/build-pages.mjs).
  // `headers()` has no effect on an export, so it is left out there.
  ...(staticExport ? {} : { headers: async () => [{ source: '/:path*', headers: securityHeaders() }] }),
};

const withNextIntl = createNextIntlPlugin('./i18n/request.ts');

export default withNextIntl(nextConfig);
