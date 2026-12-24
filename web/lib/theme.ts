'use client';

import { createContext, useContext, useEffect, useMemo } from 'react';

import { DEFAULT_ICON, FULL_COLOUR_ICONS, TILE_ICONS, iconUrl } from '@/lib/config/brandIcons';

/** Palettes: graphite and paper in styles/themes.scss, the rest in styles/palettes.scss. */
export const THEMES = [
  'graphite',
  'paper',
  'deep-teal',
  'ink-mint',
  'light-mint',
  'abyss',
  'graphite-hl',
  'pine',
  'aqua-slate',
  'paper-mint',
  'ice',
  'aqua-dark',
  'aqua-light',
  'aqua-full',
  'mint-neutral',
  'mint-cool',
  'teal-tinted',
  'aqua-tuned',
  'light-mint-oklch',
  'light-aqua',
  'hl-original',
  'hl-soft',
  'hl-night',
  'hl-teal-wash',
  'hl-green',
  'hl-light',
  'matte-hl',
  'slate-felt',
  'ink-paper',
  'paper-mint-matte',
  'newsprint-hl',
  'sage-paper-hl',
  'forest-cream',
  'moss-newsprint',
  'sage-green',
  'emerald-white',
  'kraft-pine',
  'forest-night',
  'moss-dark',
  'pine-ink',
  'charcoal-leaf',
  'walnut-moss',
  'sumi-sage',
  'dark-kraft',
  'slate-fern',
  'ledger-green',
  'tobacco-leaf',
  'washi-sumi',
  'matcha',
  'seiji',
  'aizome',
  'urushi',
  'kincha',
  'newsprint-night-hl',
  'sage-night-hl',
  'kraft-night-hl',
  'charcoal-paper-hl',
] as const;
export type ThemeName = (typeof THEMES)[number];
export const DEFAULT_THEME: ThemeName = 'mint-neutral';

/** How panels are drawn (styles/themes.scss, html[data-surface]). */
export const SURFACES = ['glass', 'solid', 'outline', 'board', 'press'] as const;
/** The corners of everything (styles/themes.scss, html[data-corners]): the four shape tokens at once. */
export const CORNERS = ['soft', 'sharp', 'square', 'round'] as const;
export type CornerStyle = (typeof CORNERS)[number];
export type SurfaceStyle = (typeof SURFACES)[number];
/** How the top of a vault page uses the vault's art (VaultHero, html[data-hero]). */
export const HEROES = ['aura', 'art', 'plain'] as const;
export type HeroStyle = (typeof HEROES)[number];
/** How vault cards in the list use the art (VaultTile, html[data-cards]): art on top with the figures on the page's
 *  surface, a panel with the art fading in from a corner, or art under the whole card, dimmed. */
export const CARD_STYLES = ['split', 'aura', 'full'] as const;
export type CardStyle = (typeof CARD_STYLES)[number];
/** How a vault's art is drawn (VaultArt, html[data-art]): drifting lava, floating ink (suminagashi), or the same ink
 *  softly blurred with the name straight on it. */
export const ART_STYLES = ['lava', 'ink', 'inkSoft'] as const;
export type ArtStyle = (typeof ART_STYLES)[number];
/** The art offered in the settings menu: lava is switched off (its drawing stays in VaultArt). */
export const ART_MENU: readonly ArtStyle[] = ['ink', 'inkSoft'];
/** How much of an ink card the print takes (VaultTile, html[data-print]): the ink across the whole card fading out
 *  downward, a muted band along the top, the framed print muted or full, or a small stamp beside the name. */
export const PRINTS = ['bleed', 'band', 'muted', 'stamp', 'print'] as const;
export type PrintStyle = (typeof PRINTS)[number];
/** The typeface of the whole app (html[data-font]): the families are loaded in app/[locale]/layout.tsx, the rules are in
 *  styles/themes.scss, and each one's own variable is in FONT_VARIABLES for the picker's previews. */
export const FONTS = [
  'geist',
  'inter',
  'plex',
  'manrope',
  'dm-sans',
  'space-grotesk',
  'jetbrains-mono',
  'fraunces',
  'lora',
  'bitter',
  'zilla-slab',
] as const;
export type FontName = (typeof FONTS)[number];
export const FONT_VARIABLES: Record<FontName, string> = {
  geist: '--font-geist',
  inter: '--font-inter',
  plex: '--font-plex',
  manrope: '--font-manrope',
  'dm-sans': '--font-dm-sans',
  'space-grotesk': '--font-space-grotesk',
  'jetbrains-mono': '--font-jetbrains-mono',
  fraunces: '--font-fraunces',
  lora: '--font-lora',
  bitter: '--font-bitter',
  'zilla-slab': '--font-zilla-slab',
};
export const STYLE_DEFAULTS = {
  surface: 'press',
  hero: 'aura',
  cards: 'aura',
  art: 'ink',
  print: 'bleed',
  corners: 'round',
  font: 'jetbrains-mono',
} as const;

let iconDraw = 0;

/** Points the tab's icon at the logo mark, recoloured to the palette's accent (CSS masks do not reach the tab).
 *  Falls back to the plain PNG; a full-colour mark is used as it is. */
const applyIcon = (id: string) => {
  const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (!link) return;
  const draw = ++iconDraw;
  if (FULL_COLOUR_ICONS.includes(id)) {
    link.href = iconUrl(id);
    return;
  }
  const image = new Image();
  image.onload = () => {
    if (draw !== iconDraw) return;
    try {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 64;
      const context = canvas.getContext('2d')!;
      context.drawImage(image, 0, 0, 64, 64);
      if (TILE_ICONS.includes(id)) {
        // Opaque tile: brightness becomes the opacity, as the page's luminance mask does.
        const pixels = context.getImageData(0, 0, 64, 64);
        const { data } = pixels;
        for (let i = 0; i < data.length; i += 4)
          data[i + 3] = (0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]) * (data[i + 3] / 255);
        context.putImageData(pixels, 0, 0);
      }
      context.globalCompositeOperation = 'source-in';
      context.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--color-accent').trim();
      context.fillRect(0, 0, 64, 64);
      link.href = canvas.toDataURL('image/png');
    } catch {
      link.href = iconUrl(id);
    }
  };
  image.onerror = () => {
    if (draw === iconDraw) link.href = iconUrl(id);
  };
  image.src = iconUrl(id);
};

/** The one look of the site: the palette, panels, corners, vault header, cards, art, print, font and logo. */
export const LOOK = {
  theme: DEFAULT_THEME,
  ...STYLE_DEFAULTS,
  icon: DEFAULT_ICON,
} as const;

/** Runs before React hydrates (inlined in the layout's <head>): the look's html[data-*] attributes. */
export const themeBootScript = `var d=document.documentElement;${Object.entries(LOOK)
  .map(([name, value]) => `d.dataset.${name}='${value}';`)
  .join('')}`;

export const ThemeContext = createContext<typeof LOOK>(LOOK);

export function useThemeState() {
  useEffect(() => applyIcon(LOOK.icon), []);
  return LOOK;
}

export const useTheme = () => useContext(ThemeContext);

/** "#rrggbb" + alpha → "rgba(...)" for canvas charts, which cannot resolve CSS variables themselves. */
const withAlpha = (hex: string, alpha: number) => {
  const value = hex.trim().replace('#', '');
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(value.slice(i, i + 2), 16));
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
};

/** The current palette's colors as literal values for lightweight-charts; recomputed when the theme changes. */
export function useChartColors() {
  const { theme } = useTheme();
  return useMemo(() => {
    const css = typeof window === 'undefined' ? null : getComputedStyle(document.documentElement);
    const read = (name: string, fallback: string) => css?.getPropertyValue(name).trim() || fallback;
    const positive = read('--color-positive', '#22c55e');
    const negative = read('--color-negative', '#ef4444');
    const border = read('--color-border', '#22304a');
    return {
      theme,
      text: read('--color-text-muted', '#94a3b8'),
      grid: withAlpha(border, 0.55),
      accent: read('--color-accent', '#f5a524'),
      warning: read('--color-warning', '#f59e0b'),
      surfaceRaised: read('--color-surface-raised', '#18233a'),
      positive,
      negative,
      positiveFill: withAlpha(positive, 0.26),
      positiveFade: withAlpha(positive, 0.02),
      negativeFill: withAlpha(negative, 0.26),
      negativeFade: withAlpha(negative, 0.02),
      positiveVolume: withAlpha(positive, 0.32),
      negativeVolume: withAlpha(negative, 0.32),
    };
  }, [theme]);
}
