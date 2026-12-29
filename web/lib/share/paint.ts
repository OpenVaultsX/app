import type { FlowSheet } from '@/lib/art/inkArt';
import { paintInkSheet } from '@/lib/art/inkPaint';

import { CARD_THEMES, type CardLayout, type CardLine, type CardTheme } from './card';
import { FACES } from './faces';

/** A line's font for the canvas: next/font puts each family's name in a custom property on the page (app/fonts.ts). */
const fontOf = (css: CSSStyleDeclaration, { font, size }: CardLine) => {
  const { weight, cssVar, fallback } = FACES[font];
  return `${weight} ${size}px ${css.getPropertyValue(cssVar).trim() || fallback}, ${fallback}`;
};

/**
 * A card as a PNG at its full size, drawn in the browser: the ink in its box, then every line where lib/share/card.ts
 * put it. `page` is an element of the page, for its fonts; a face that fails to load is drawn in the fallback.
 */
export async function cardPicture(
  page: Element,
  layout: CardLayout,
  sheet: FlowSheet,
  theme: CardTheme,
): Promise<Blob | null> {
  const { width, height, art, lines } = layout;
  const tones = CARD_THEMES[theme];
  const css = getComputedStyle(page);
  // A canvas draws with the faces the page has at that moment.
  await Promise.allSettled(lines.map((line) => document.fonts.load(fontOf(css, line), line.text)));
  const canvas = Object.assign(document.createElement('canvas'), { width, height });
  const context = canvas.getContext('2d');
  if (!context) return null;
  const ink = Object.assign(document.createElement('canvas'), { width: art.width, height: art.height });
  paintInkSheet(ink, sheet.colors, sheet.base, tones);
  context.fillStyle = tones.paper;
  context.fillRect(0, 0, width, height);
  context.drawImage(ink, 0, 0);
  for (const line of lines) {
    context.font = fontOf(css, line);
    context.fillStyle = tones[line.tone];
    context.fillText(line.text, line.x, line.y);
  }
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
}
