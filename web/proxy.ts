import { NextResponse, type NextRequest } from 'next/server';
import createMiddleware from 'next-intl/middleware';

import { routing } from './i18n/routing';

const intl = createMiddleware(routing);

export default function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  // The site was English and Russian; old Russian links open the same page in English.
  if (pathname === '/ru' || pathname.startsWith('/ru/')) {
    const url = request.nextUrl.clone();
    url.pathname = pathname.slice(3) || '/';
    return NextResponse.redirect(url, 308);
  }
  return intl(request);
}

export const config = {
  matcher: ['/', '/(en|ru)/:path*', '/((?!api|_next|_vercel|.*\\..*).*)'],
};
