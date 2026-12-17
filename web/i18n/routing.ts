import { defineRouting } from 'next-intl/routing';
import { createNavigation } from 'next-intl/navigation';

import { defaultLocale, locales } from './locales';

export const routing = defineRouting({
  locales,
  defaultLocale,
  // A static export has no middleware to add the default locale, so its links carry it.
  localePrefix: process.env.NEXT_PUBLIC_STATIC_EXPORT === '1' ? 'always' : 'as-needed',
  localeDetection: false,
});

export const { Link, redirect, usePathname, useRouter } = createNavigation(routing);
