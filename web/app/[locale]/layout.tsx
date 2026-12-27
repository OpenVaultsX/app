import React from 'react';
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
import { notFound } from 'next/navigation';
import Script from 'next/script';
import { NextIntlClientProvider, hasLocale } from 'next-intl';
import { getMessages, setRequestLocale } from 'next-intl/server';

import Footer from '@/components/Footer/Footer';
import Header from '@/components/Header/Header';
import { themeBootScript } from '@/lib/theme';
import { routing } from '@/i18n/routing';
import shared from '@/styles/shared.module.scss';

import Providers from '../providers';
import TxToasts from '@/components/TxToasts/TxToasts';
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

// The tab icon is app/icon.svg, a copy of public/brand/icons/mark-d-green-gold.svg (DEFAULT_ICON): Next links it on
// every page, the root not-found included, so browsers no longer fall back to asking for /favicon.ico.
export const metadata: Metadata = {
  title: 'OpenVaults',
  description: 'Trading vaults on Hyperliquid, held by HyperEVM contracts.',
};

export function generateStaticParams() {
  return routing.locales.map((locale) => ({ locale }));
}

export default async function LocaleLayout({ children, params }: Props) {
  const { locale } = await params;
  if (!hasLocale(routing.locales, locale)) notFound();
  setRequestLocale(locale);
  const messages = await getMessages();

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
      suppressHydrationWarning
    >
      <body>
        <Script
          id="theme-boot"
          strategy="beforeInteractive"
        >
          {themeBootScript}
        </Script>
        <NextIntlClientProvider messages={messages}>
          <Providers>
            <Header />
            <main className={`${shared.container} ${styles.main}`}>{children}</main>
            <Footer />
            <TxToasts />
          </Providers>
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
