'use client';

import { useState } from 'react';

import { avatarSrc } from '@/lib/types/profile';

/** The leader's picture as an address to load; null without one, or once it failed to load (the vault's art stands in). */
export function useAvatar(avatar: string) {
  const [failed, setFailed] = useState<string | null>(null);
  const src = avatarSrc(avatar);
  return { src: src === failed ? null : src, onError: () => setFailed(src) };
}
