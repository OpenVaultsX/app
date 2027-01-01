/**
 * The address this build is served from. Link previews need absolute addresses, and the server behind nginx cannot
 * tell its public name by itself: the server's start script and the Pages workflow pass it in.
 */
export const siteUrl = (process.env.NEXT_PUBLIC_SITE_URL?.trim() || 'https://openvaults.io').replace(/\/+$/, '');

/** An absolute address on this site, under the base path of a build that has one. */
export const siteHref = (path: string) => `${siteUrl}${process.env.NEXT_PUBLIC_BASE_PATH ?? ''}${path}`;

/** The same without the scheme, as a picture shows it: "openvaults.io/vault/0x1111…1111". */
export const siteLabel = (path = '') => siteHref(path).replace(/^https?:\/\//, '');

/** The sheet of ink behind the landing's hero, which is also the art of the site's own link picture. */
export const HERO_INK = { seed: 'openvaults-hero', monthReturn: 0.2 } as const;
