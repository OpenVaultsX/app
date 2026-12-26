import { DM_Mono, Hanken_Grotesk } from 'next/font/google';

// The faces of the landing page and the app (one product): a grotesk for text and a mono for figures.
export const hanken = Hanken_Grotesk({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
  variable: '--font-landing',
  display: 'swap',
});
export const dmMono = DM_Mono({
  subsets: ['latin'],
  weight: ['400', '500'],
  variable: '--font-landing-mono',
  display: 'swap',
});

export const productFonts = `${hanken.variable} ${dmMono.variable}`;
