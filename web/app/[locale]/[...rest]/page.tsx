import { notFound } from 'next/navigation';

/** Any path no page matches renders app/[locale]/not-found.tsx, in the visitor's language. */
export default function CatchAll() {
  notFound();
}
