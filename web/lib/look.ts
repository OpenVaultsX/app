import { DEFAULT_ICON } from '@/lib/config/brandIcons';
import type { ThemeName } from '@/lib/theme';

/**
 * The one look of the site: the palette, panels, corners, vault header, cards, art, print, font and logo. A plain
 * module (no 'use client'), so the server layout can read it: lib/theme.ts is a client module, and a server component
 * importing a value from one gets a reference, not the value.
 */

export const DEFAULT_THEME: ThemeName = 'mint-neutral';

export const STYLE_DEFAULTS = {
  surface: 'press',
  hero: 'aura',
  cards: 'aura',
  art: 'ink',
  print: 'bleed',
  corners: 'round',
  font: 'jetbrains-mono',
} as const;

export const LOOK = {
  theme: DEFAULT_THEME,
  ...STYLE_DEFAULTS,
  icon: DEFAULT_ICON,
} as const;

/**
 * The look's html[data-*] attributes, rendered on <html> by the layout. Once an inline script set them before
 * hydration; attributes in the markup arrive earlier still and need no script the Content-Security-Policy must admit.
 */
export const lookAttributes: Record<`data-${string}`, string> = Object.fromEntries(
  Object.entries(LOOK).map(([name, value]) => [`data-${name}`, value]),
);
