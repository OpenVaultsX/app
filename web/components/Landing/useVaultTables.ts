'use client';

import type React from 'react';

import { useRouter } from '@/i18n/routing';

/** A row opens its vault; the name is the link for keyboards and screen readers. */
export function useOpen() {
  const router = useRouter();
  return (event: React.MouseEvent<HTMLTableRowElement>, address: string) => {
    if ((event.target as HTMLElement).closest('a')) return;
    router.push(`/vault/${address}`);
  };
}
