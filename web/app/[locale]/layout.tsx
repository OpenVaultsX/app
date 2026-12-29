import React, { Suspense } from 'react';
import type { Metadata } from 'next';
import {
  Bitter,
  DM_Sans,
  Fraunces,
  Geist,
  IBM_Plex_Sans,
  Inter,
  Instrument_Serif,
  JetBrains_Mono,
  Lora,
  Manrope,
  Space_Grotesk,
  Zilla_Slab,
} from 'next/font/google';
import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { NextIntlClientProvider, hasLocale } from 'next-intl';
import { getMessages, setRequestLocale } from 'next-intl/server';

import { lookAttributes } from '@/lib/look';
import { routing } from '@/i18n/routing';
import shared from '@/styles/shared.module.scss';

import Providers from '../providers';
import ReferralCapture from '@/components/ReferralCapture/ReferralCapture';
import TxToasts from '@/components/TxToasts/TxToasts';
import UnderConstruction from '@/components/UnderConstruction/UnderConstruction';
import { MAINTENANCE } from '@/lib/config/constants';
import { siteHref, siteUrl } from '@/lib/config/site';
import styles from './layout.module.scss';

type Props = {
  children: React.ReactNode;
  params: Promise<{ locale: string }>;
};

// Geist, one family for everything (ui-ux-pro-max "fintech/trading" pairing): tabular figures for numbers, a heavier
// tighter cut for headlines. Covers Cyrillic.
const geist = Geist({ subsets: ['latin', 'cyrillic'], variable: '--font-geist', display: 'swap' });
// The other typefaces of the settings menu's font picker (styles/themes.scss, html[data-font]). A face is only
// downloaded once the page uses it, so they cost nothing until someone picks one.
const inter = Inter({ subsets: ['latin', 'cyrillic'], variable: '--font-inter', display: 'swap', preload: false });
const plex = IBM_Plex_Sans({
  subsets: ['latin', 'cyrillic'],
  weight: ['400', '500', '600', '700'],
  variable: '--font-plex',
  display: 'swap',
  preload: false,
});
const manrope = Manrope({
  subsets: ['latin', 'cyrillic'],
  variable: '--font-manrope',
  display: 'swap',
  preload: false,
});
const dmSans = DM_Sans({ subsets: ['latin'], variable: '--font-dm-sans', display: 'swap', preload: false });
const spaceGrotesk = Space_Grotesk({
  subsets: ['latin'],
  variable: '--font-space-grotesk',
  display: 'swap',
  preload: false,
});
const jetbrainsMono = JetBrains_Mono({
  subsets: ['latin', 'cyrillic'],
  variable: '--font-jetbrains-mono',
  display: 'swap',
  preload: false,
});
// The italic half of the wordmark ("Open" + "vaults"), as Hyperliquid sets "Hyper" + "liquid". Nowhere else.
// Serif faces for the paper and wood looks: soft (Fraunces), bookish (Lora), slab (Bitter, Zilla Slab).
const fraunces = Fraunces({ subsets: ['latin'], variable: '--font-fraunces', display: 'swap', preload: false });
const lora = Lora({ subsets: ['latin', 'cyrillic'], variable: '--font-lora', display: 'swap', preload: false });
const bitter = Bitter({ subsets: ['latin', 'cyrillic'], variable: '--font-bitter', display: 'swap', preload: false });
const zillaSlab = Zilla_Slab({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
  variable: '--font-zilla-slab',
  display: 'swap',
  preload: false,
});
const accent = Instrument_Serif({ subsets: ['latin'], weight: '400', style: 'italic', variable: '--font-accent' });

const DESCRIPTION = 'Trading vaults on Hyperliquid, held by HyperEVM contracts.';

// The tab icon is app/icon.svg, a copy of public/brand/icons/mark-neon.svg (DEFAULT_ICON): Next links it on
// every page, the root not-found included, so browsers no longer fall back to asking for /favicon.ico.
export const metadata: Metadata = {
  metadataBase: new URL(siteUrl),
  title: 'OpenVaults',
  description: DESCRIPTION,
  // What a shared link shows (app/og draws the picture); a vault's pages put their own in place of it.
  openGraph: {
    type: 'website',
    siteName: 'OpenVaults',
    title: 'OpenVaults',
    description: DESCRIPTION,
    images: [{ url: siteHref('/og/site.png'), width: 1200, height: 630, alt: 'OpenVaults' }],
  },
  twitter: { card: 'summary_large_image' },
  // Kept out of search engines (also robots.txt and the X-Robots-Tag header on the server build).
  robots: { index: false, follow: false, nocache: true, googleBot: { index: false, follow: false } },
};

export function generateStaticParams() {
  return routing.locales.map((locale) => ({ locale }));
}

// The static export has no request: its pages are prerendered and carry their policy as a <meta> (scripts/build-pages.mjs).
const staticExport = process.env.NEXT_PUBLIC_STATIC_EXPORT === '1';

export default async function LocaleLayout({ children, params }: Props) {
  const { locale } = await params;
  if (!hasLocale(routing.locales, locale)) notFound();
  setRequestLocale(locale);
  const messages = await getMessages();
  // Reading the request's nonce (proxy.ts) renders the page per request, so Next's inline scripts carry it and the
  // Content-Security-Policy admits them; a prerendered page would hold scripts without it.
  if (!staticExport) await headers();

  return (
    <html
      lang={locale}
      className={[
        geist,
        inter,
        plex,
        manrope,
        dmSans,
        spaceGrotesk,
        jetbrainsMono,
        fraunces,
        lora,
        bitter,
        zillaSlab,
        accent,
      ]
        .map((f) => f.variable)
        .join(' ')}
      {...lookAttributes}
      suppressHydrationWarning
    >
      <body>
        <NextIntlClientProvider messages={messages}>
          <Providers>
            {MAINTENANCE ? (
              <main className={`${shared.container} ${styles.main}`}>
                <UnderConstruction />
              </main>
            ) : (
              <>
                <main className={`${shared.container} ${styles.main}`}>{children}</main>
                <TxToasts />
                <Suspense fallback={null}>
                  <ReferralCapture />
                </Suspense>
              </>
            )}
          </Providers>
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
