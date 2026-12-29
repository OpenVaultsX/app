/**
 * The four faces a share card is set in: the product's own (app/fonts.ts loads them for the pages; assets/fonts holds
 * the same as TrueType for the pictures). The server (app/og/draw.tsx), the browser (lib/share/paint.ts) and the
 * layout (lib/share/card.ts) all read this one map; the faces' measures come from the files, through
 * scripts/sync-fonts.mjs, into faces.generated.ts.
 */
import type { FaceFile } from './faces.generated';

export type CardFont = 'sans' | 'sansBold' | 'mono' | 'monoBold';

export type Face = {
  /** The family's name, as the picture library and the canvas know it. */
  family: string;
  weight: 400 | 500 | 600;
  /** The TrueType file in assets/fonts, without its extension; its measures are in faces.generated.ts. */
  file: FaceFile;
  /** The custom property next/font puts the family's name in (app/fonts.ts). */
  cssVar: '--font-sans' | '--font-mono';
  /** Drawn in the browser when the face has not loaded. */
  fallback: 'sans-serif' | 'monospace';
};

export const FACES: Record<CardFont, Face> = {
  sans: {
    family: 'Hanken Grotesk',
    weight: 400,
    file: 'HankenGrotesk-Regular',
    cssVar: '--font-sans',
    fallback: 'sans-serif',
  },
  sansBold: {
    family: 'Hanken Grotesk',
    weight: 600,
    file: 'HankenGrotesk-SemiBold',
    cssVar: '--font-sans',
    fallback: 'sans-serif',
  },
  mono: { family: 'DM Mono', weight: 400, file: 'DMMono-Regular', cssVar: '--font-mono', fallback: 'monospace' },
  monoBold: { family: 'DM Mono', weight: 500, file: 'DMMono-Medium', cssVar: '--font-mono', fallback: 'monospace' },
};

export const CARD_FONTS = Object.keys(FACES) as CardFont[];
