import type { NextConfig } from 'next';
import createNextIntlPlugin from 'next-intl/plugin';
import path from 'path';

const nextConfig: NextConfig = {
  output: 'standalone',
  agentRules: false,
  trailingSlash: false,
  sassOptions: {
    includePaths: [path.resolve('./')],
  },
};

const withNextIntl = createNextIntlPlugin('./i18n/request.ts');

export default withNextIntl(nextConfig);
