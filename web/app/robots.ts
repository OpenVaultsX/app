import type { MetadataRoute } from 'next';

// Every crawler is kept out of the whole site (the pages also carry a robots meta and, on the server, X-Robots-Tag).
export const dynamic = 'force-static';

export default function robots(): MetadataRoute.Robots {
  return { rules: [{ userAgent: '*', disallow: '/' }] };
}
