import { getTranslations } from 'next-intl/server';

import { defaultLocale } from '@/i18n/locales';
import { HERO_INK, siteLabel } from '@/lib/config/site';
import { cardLayout } from '@/lib/share/card';

import { drawCard, png } from '../draw';

/** The picture of a link to the site itself, 1200×630, drawn once at build time. */
export const dynamic = 'force-static';

export async function GET() {
  const t = await getTranslations({ locale: defaultLocale, namespace: 'Preview' });
  const texts = { brand: t('brand'), title: t('siteTitle'), line: t('siteLine'), link: siteLabel() };
  return png(await drawCard(cardLayout(texts, 'wide'), HERO_INK.seed, HERO_INK.monthReturn), 3600);
}
