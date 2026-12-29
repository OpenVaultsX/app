/**
 * The colours that both code and styles paint with: the floating ink's paper and inks (lib/art/inkArt.ts), the app
 * shell's sheet for that art, and the share card's two looks. This file is the source; scripts/sync-tokens.mjs writes
 * styles/tokens/_ink.scss from it (npm run tokens:sync; tokens.test.ts fails when the two disagree), and
 * styles/variables.scss forwards that file. Plain TypeScript with no imports: the script runs it in Node as it is.
 */

/** The ink art's own colours, whatever the theme: cream paper, indigo ink, the inks a return adds, and the text that
 *  reads on that paper. */
export const INK = {
  paper: '#efe6d1',
  indigo: '#1d2a4a',
  green: '#2f6b4f',
  vermilion: '#b8432c',
  muted: '#5a6276',
} as const;

/** The app shell (components/AppShell): the dark sheet its art is painted on (--ink-paper, --ink-indigo) and the text
 *  and result colours of its default theme, which the share card's night look writes in. */
export const SHELL = {
  inkPaper: '#1a1d1f',
  inkIndigo: '#6a82c2',
  text: '#e7e9ea',
  textMuted: '#9ba1a6',
  positive: '#6cc396',
  negative: '#ef7f66',
} as const;

/** The band behind the landing hero (components/Landing/InkBand): the same sheet, near black. */
export const BAND_INK = { paper: '#0b0d0e', indigo: '#1a2230' } as const;

/** The share card's two looks (lib/share/card.ts): the app's night sheet, and the art's own paper. */
export const CARD_THEMES = {
  night: {
    paper: SHELL.inkPaper,
    indigo: SHELL.inkIndigo,
    ink: SHELL.text,
    dim: SHELL.textMuted,
    gain: SHELL.positive,
    loss: SHELL.negative,
  },
  paper: {
    paper: INK.paper,
    indigo: INK.indigo,
    ink: INK.indigo,
    dim: INK.muted,
    gain: INK.green,
    loss: INK.vermilion,
  },
} as const;

/** What styles/tokens/_ink.scss holds, by variable name. */
export const SCSS_TOKENS = {
  inkPaper: INK.paper,
  inkIndigo: INK.indigo,
  inkGreen: INK.green,
  inkVermilion: INK.vermilion,
  inkMuted: INK.muted,
  shellInkPaper: SHELL.inkPaper,
  shellInkIndigo: SHELL.inkIndigo,
  shellText: SHELL.text,
  shellTextMuted: SHELL.textMuted,
  shellPositive: SHELL.positive,
  shellNegative: SHELL.negative,
} as const;
