import { notFound } from 'next/navigation';

/** One page for the static site, which serves its own 404 (scripts/build-pages.mjs). */
export function generateStaticParams() {
  return [{ rest: ['not-found'] }];
}

/** Any path no page matches renders app/[locale]/not-found.tsx, in the visitor's language. */
export default function CatchAll() {
  notFound();
}
