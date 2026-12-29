import { readFile } from 'node:fs/promises';
import path from 'node:path';

import React from 'react';
import { ImageResponse } from 'next/og';

import { inkReturn, inkSheet } from '@/lib/art/inkArt';
import { inkSvg } from '@/lib/art/inkSvg';
import { CARD_THEMES, type CardLayout } from '@/lib/share/card';
import { FACES } from '@/lib/share/faces';
import { FACE_METRICS } from '@/lib/share/faces.generated';

// The picture library reads the faces as TrueType (assets/fonts), which next/font does not keep.
type Loaded = { name: string; data: Buffer; weight: 400 | 500 | 600; style: 'normal' };
let faces: Promise<Loaded[]> | undefined;
const loadFaces = () =>
  (faces ??= Promise.all(
    Object.values(FACES).map(async ({ file, family, weight }) => ({
      name: family,
      data: await readFile(path.join(process.cwd(), 'assets/fonts', `${file}.ttf`)),
      weight,
      style: 'normal' as const,
    })),
  ));

/** A card as a PNG, in the app's dark look: the ink of `seed` and the lines where lib/share/card.ts put them. */
export async function drawCard(layout: CardLayout, seed: string, monthReturn: number | null): Promise<ArrayBuffer> {
  const { width, height, art, lines } = layout;
  const theme = CARD_THEMES.night;
  const ink = inkSvg(inkSheet(seed, inkReturn(monthReturn)), art.width, art.height, theme);
  const response = new ImageResponse(
    <div style={{ display: 'flex', position: 'relative', width, height, background: theme.paper }}>
      <img
        src={`data:image/svg+xml;base64,${Buffer.from(ink).toString('base64')}`}
        width={art.width}
        height={art.height}
        alt=""
      />
      {lines.map(({ text, x, y, size, font, tone }) => {
        const { family, weight, file } = FACES[font];
        const { ascender, descender, unitsPerEm } = FACE_METRICS[file];
        return (
          <div
            key={y}
            style={{
              position: 'absolute',
              left: x,
              // From the baseline to the top of a line one em high, by the face's own ascender and descender.
              top: y - ((1 + (ascender + descender) / unitsPerEm) / 2) * size,
              color: theme[tone],
              fontFamily: family,
              fontSize: size,
              fontWeight: weight,
              lineHeight: 1,
              whiteSpace: 'nowrap',
            }}
          >
            {/* One unbreakable run: laid out word by word, the gaps between words lose the kerning. */}
            {text.replaceAll(' ', '\u00a0')}
          </div>
        );
      })}
    </div>,
    { width, height, fonts: await loadFaces() },
  );
  return response.arrayBuffer();
}

/** The picture library asks here for letters assets/fonts lack. */
const LETTERS_FROM = 'https://fonts.googleapis.com/css2?family=Noto+Sans&text=a';
const LETTERS_MS = 3_000;
/** After one failed attempt nobody waits LETTERS_MS again for this long: an outage costs a minute of plain cards. */
const REFUSED_MS = 60_000;
let refusedUntil = 0;

/**
 * A drawing with letters of others. The library waits for them without a limit and puts boxes where it gets none, so
 * this rejects when nobody answers there or the whole takes too long, and at once for a minute after either.
 */
export async function withBorrowedLetters<T>(draw: () => Promise<T>, within = LETTERS_MS): Promise<T> {
  if (Date.now() < refusedUntil) throw new Error('Google Fonts refused lately');
  const refuse = (cause: unknown) => {
    refusedUntil = Date.now() + REFUSED_MS;
    throw cause;
  };
  const limit = AbortSignal.timeout(within);
  const { ok, status } = await fetch(LETTERS_FROM, { signal: limit }).catch(refuse);
  if (!ok) refuse(new Error(`Google Fonts answered ${status}`));
  const isLate = new Promise<never>((_, reject) =>
    limit.addEventListener('abort', () => {
      refusedUntil = Date.now() + REFUSED_MS;
      reject(limit.reason);
    }),
  );
  return Promise.race([draw(), isLate]);
}

export const png = (body: ArrayBuffer, maxAge: number) =>
  new Response(body, { headers: { 'Content-Type': 'image/png', 'Cache-Control': `public, max-age=${maxAge}` } });
