/** Types of scripts/sync-fonts.mjs for lib/share/card.test.ts, which checks faces.generated.ts against the fonts. */
export const FIRST_CHAR: number;
export const LAST_CHAR: number;
export function readFace(font: Buffer): {
  unitsPerEm: number;
  ascender: number;
  descender: number;
  glyph: (code: number) => number;
  advance: (code: number) => number;
};
export function measure(font: Buffer): {
  unitsPerEm: number;
  ascender: number;
  descender: number;
  fixed: number | null;
  advances: number[];
};
