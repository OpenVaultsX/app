'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { getAddress } from 'viem';

import { inkReturn } from '@/lib/art/inkArt';
import { requestSheet } from '@/lib/art/inkSheets';
import { siteLabel } from '@/lib/config/site';
import {
  CARD_SIZES,
  cardLayout,
  plain,
  titleOf,
  vaultCardTexts,
  type CardFormat,
  type CardOptions,
  type CardTheme,
  type CardVault,
} from '@/lib/share/card';
import { cardPicture } from '@/lib/share/paint';
import { shortAddress } from '@/lib/utils/format';

/** A name being typed is drawn once the leader pauses, not on every letter. */
const PAUSE_MS = 150;

/** The vault's page on this copy of the site. */
const pageOf = (address: string) =>
  `${window.location.origin}${window.location.pathname.split('/vault/')[0]}/vault/${address}`;

/** The picture as an address an <img> may show: the site's CSP allows data:, not blob:. */
const dataUrl = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });

/** The picture to the device: a phone's share sheet puts it with the photos, anything else downloads the file. */
async function keepPicture(blob: Blob, name: string) {
  const file = new File([blob], name, { type: blob.type });
  if (window.matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [file] })) {
    try {
      return await navigator.share({ files: [file] });
    } catch (cause) {
      if (cause instanceof DOMException && cause.name === 'AbortError') return;
    }
  }
  const url = URL.createObjectURL(blob);
  Object.assign(document.createElement('a'), { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** The card's format and look, the picture drawn from them, and the ways to post it. */
export function useShareCard(vault: CardVault, options: CardOptions) {
  const t = useTranslations('ShareCard');
  const frame = useRef<HTMLDivElement>(null);
  const [format, setFormat] = useState<CardFormat>('wide');
  const [theme, setTheme] = useState<CardTheme>('night');
  const [picture, setPicture] = useState<{ blob: Blob; src: string; format: CardFormat } | null>(null);
  const [copied, setCopied] = useState(false);

  // The words as one string: the card is laid out and drawn again only when something on it changed.
  const words = JSON.stringify(vaultCardTexts(vault, t, options));
  const layout = useMemo(() => cardLayout(JSON.parse(words), format), [words, format]);
  const level = inkReturn(vault.month);

  useEffect(() => {
    let current = true;
    const draw = async () => {
      const sheet = await requestSheet(vault.address, level);
      const blob = current && frame.current && (await cardPicture(frame.current, layout, sheet, theme));
      if (!blob) return;
      const src = await dataUrl(blob);
      if (current) setPicture({ blob, src, format });
    };
    const timer = setTimeout(() => void draw().catch(() => undefined), PAUSE_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [vault.address, level, layout, theme, format]);

  const name = titleOf(vault);
  const headline = plain(vault.profile?.headline ?? '');
  const page = pageOf(vault.address);
  const post = new URLSearchParams({
    text: headline ? t('postHeadline', { name, headline }) : t('post', { name }),
    url: page,
  });
  const copy = () =>
    void navigator.clipboard?.writeText(page).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });

  // The picture on screen keeps its own shape until the next one is drawn.
  const shown = picture?.format ?? format;
  const [width, height] = CARD_SIZES[shown];
  return {
    frame,
    format,
    theme,
    picture,
    copied,
    name,
    shown,
    width,
    height,
    post,
    link: siteLabel(`/vault/${shortAddress(getAddress(vault.address))}`),
    setFormat,
    setTheme,
    copy,
    save: () =>
      picture && void keepPicture(picture.blob, `openvaults-${vault.address.slice(0, 8).toLowerCase()}-${shown}.png`),
  };
}
