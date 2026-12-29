import type { MetadataRoute } from 'next';

// Crawlers are kept out of the whole site (the pages also carry a robots meta and, on the server, X-Robots-Tag). The
// robots named here fetch a page only because someone shared its link, to show its title and picture: X refuses to
// show either when robots.txt keeps Twitterbot out.
const PREVIEW_ROBOTS = [
  'Twitterbot',
  'TelegramBot',
  'Discordbot',
  'Slackbot',
  'Slackbot-LinkExpanding',
  'facebookexternalhit',
  'WhatsApp',
  'LinkedInBot',
];

export const dynamic = 'force-static';

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      { userAgent: PREVIEW_ROBOTS, allow: '/' },
      { userAgent: '*', disallow: '/' },
    ],
  };
}
