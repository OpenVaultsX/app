import { NextResponse, type NextRequest } from 'next/server';
import createMiddleware from 'next-intl/middleware';

import { routing } from './i18n/routing';
import { contentSecurityPolicy, cspOptionsFromEnv } from './lib/security/csp';

const intl = createMiddleware(routing);

/** 128 random bits, base64: one per request, never reused. */
const makeNonce = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))));

export default function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  // The site was English and Russian; old Russian links open the same page in English.
  if (pathname === '/ru' || pathname.startsWith('/ru/')) {
    const url = request.nextUrl.clone();
    url.pathname = pathname.slice(3) || '/';
    return NextResponse.redirect(url, 308);
  }
  // The Content-Security-Policy with this request's nonce (lib/security/csp.ts). Next reads the nonce from the
  // request's own Content-Security-Policy header and puts it on every inline script it renders; next-intl copies the
  // request headers into its response, so setting them here is enough. The pages read `x-nonce` (app/[locale]/layout.tsx)
  // and so render per request, which a nonce needs.
  const nonce = makeNonce();
  // Each variable named in full: Next fixes NEXT_PUBLIC_* at build time only where it sees the name, and the policy
  // must describe the hosts the built bundle talks to, not what .env holds when the server starts.
  const policy = contentSecurityPolicy({
    ...cspOptionsFromEnv({
      NEXT_PUBLIC_NETWORK: process.env.NEXT_PUBLIC_NETWORK,
      NEXT_PUBLIC_INDEXER_URL: process.env.NEXT_PUBLIC_INDEXER_URL,
      NEXT_PUBLIC_LOCAL_RPC_URL: process.env.NEXT_PUBLIC_LOCAL_RPC_URL,
      NODE_ENV: process.env.NODE_ENV,
    }),
    nonce,
  });
  request.headers.set('content-security-policy', policy);
  request.headers.set('x-nonce', nonce);
  const response = intl(request);
  response.headers.set('content-security-policy', policy);
  return response;
}

export const config = {
  matcher: ['/', '/(en|ru)/:path*', '/((?!api|_next|_vercel|.*\\..*).*)'],
};
