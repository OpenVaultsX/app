import type { NextConfig } from 'next';
import createNextIntlPlugin from 'next-intl/plugin';
import path from 'path';

// STATIC_EXPORT=1 builds a static site for GitHub Pages (scripts/build-pages.mjs): no server, the pages live under
// NEXT_PUBLIC_BASE_PATH (the repository's name) and every URL carries its locale.
const staticExport = process.env.STATIC_EXPORT === '1';

const nextConfig: NextConfig = {
  output: staticExport ? 'export' : 'standalone',
  basePath: staticExport ? process.env.NEXT_PUBLIC_BASE_PATH || '' : '',
  images: { unoptimized: staticExport },
  agentRules: false,
  trailingSlash: staticExport,
  sassOptions: {
    includePaths: [path.resolve('./')],
  },
};

const withNextIntl = createNextIntlPlugin('./i18n/request.ts');

export default withNextIntl(nextConfig);
