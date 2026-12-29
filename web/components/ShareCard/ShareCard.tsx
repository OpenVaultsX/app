'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';
import { getAddress } from 'viem';

import { inkReturn } from '@/lib/art/inkArt';
import { requestSheet } from '@/lib/art/inkSheets';
import { siteLabel } from '@/lib/config/site';
import {
  CARD_SIZES,
  cardLayout,
  DEFAULT_CARD,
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
import Button, { buttonClass } from '@/ui/Button/Button';

import styles from './ShareCard.module.scss';

type Props = {
  /** The vault as the card shows it; the leader's name and headline may be ones not saved yet. */
  vault: CardVault;
  options?: CardOptions;
  /** More choices, under the format and the look. */
  children?: React.ReactNode;
  /** Said right above the buttons. */
  note?: React.ReactNode;
};

const FORMATS: readonly CardFormat[] = ['wide', 'square', 'story'];
const THEMES: readonly CardTheme[] = ['night', 'paper'];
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

/**
 * A vault's share card, drawn as the picture it will be posted as (three formats, two looks), with the ways to post
 * it: a post on X with the link, the picture as a file, the link. The link shows the same card by itself (app/og).
 */
const ShareCard: React.FC<Props> = ({ vault, options = DEFAULT_CARD, children, note }) => {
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
  const choice = <T extends CardFormat | CardTheme>(
    label: string,
    value: T,
    all: readonly T[],
    set: (v: T) => void,
  ) => (
    <span
      className={styles.choice}
      role="group"
      aria-label={label}
    >
      {all.map((option) => (
        <button
          key={option}
          type="button"
          aria-pressed={value === option}
          className={clsx(value === option && styles.on)}
          onClick={() => set(option)}
        >
          {t(option as CardFormat | CardTheme)}
        </button>
      ))}
    </span>
  );

  return (
    <div className={styles.share}>
      <div
        ref={frame}
        className={styles.frame}
      >
        {picture ? (
          <img
            src={picture.src}
            width={width}
            height={height}
            className={styles[shown]}
            alt={t('aria', { name })}
          />
        ) : (
          <span
            className={clsx(styles.blank, styles[shown])}
            style={{ aspectRatio: `${width} / ${height}` }}
          />
        )}
      </div>
      <div className={styles.choices}>
        {choice(t('format'), format, FORMATS, setFormat)}
        {choice(t('look'), theme, THEMES, setTheme)}
      </div>
      {children}
      {note ? <p className={styles.note}>{note}</p> : null}
      <div className={styles.actions}>
        <a
          href={`https://x.com/intent/post?${post}`}
          target="_blank"
          rel="noreferrer"
          className={buttonClass()}
        >
          {t('postOnX')}
        </a>
        <Button
          theme="secondary"
          disabled={!picture}
          onClick={() =>
            picture &&
            void keepPicture(picture.blob, `openvaults-${vault.address.slice(0, 8).toLowerCase()}-${shown}.png`)
          }
        >
          {t('save')}
        </Button>
        <Button
          theme="secondary"
          onClick={copy}
        >
          {copied ? t('copied') : t('copy')}
        </Button>
      </div>
      <p className={styles.link}>{siteLabel(`/vault/${shortAddress(getAddress(vault.address))}`)}</p>
    </div>
  );
};

export default ShareCard;
