'use client';

import { createContext, useContext, useEffect, useMemo, useState } from 'react';

import { BRAND_ICONS, DEFAULT_ICON, FULL_COLOUR_ICONS, TILE_ICONS, iconUrl } from '@/lib/config/brandIcons';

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
export const DEFAULT_THEME: ThemeName = 'hl-night';
export const THEME_STORAGE_KEY = 'hypervaults:theme';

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
  surface: 'board',
  hero: 'aura',
  cards: 'aura',
  art: 'inkSoft',
  print: 'bleed',
  corners: 'round',
  font: 'zilla-slab',
} as const;
const SURFACE_STORAGE_KEY = 'hypervaults:surface';
const HERO_STORAGE_KEY = 'hypervaults:hero';
const CARDS_STORAGE_KEY = 'hypervaults:cards';
const ART_STORAGE_KEY = 'hypervaults:art';
const PRINT_STORAGE_KEY = 'hypervaults:print';
const CORNERS_STORAGE_KEY = 'hypervaults:corners';
const FONT_STORAGE_KEY = 'hypervaults:font';
// A new key when the default logo changes, so an earlier pick from the menu does not hide it.
const ICON_STORAGE_KEY = 'hypervaults:icon3';

let iconDraw = 0;

/** Points the tab's icon at the chosen logo mark, recoloured to the palette's accent (CSS masks do not reach the tab).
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

/**
 * Runs before React hydrates (inlined in the layout's <head>), so the saved palette applies without a flash of the
 * default one.
 */
export const themeBootScript = `var d=document.documentElement;d.dataset.theme='${DEFAULT_THEME}';d.dataset.surface='${STYLE_DEFAULTS.surface}';d.dataset.hero='${STYLE_DEFAULTS.hero}';d.dataset.cards='${STYLE_DEFAULTS.cards}';d.dataset.art='${STYLE_DEFAULTS.art}';d.dataset.print='${STYLE_DEFAULTS.print}';d.dataset.corners='${STYLE_DEFAULTS.corners}';d.dataset.font='${STYLE_DEFAULTS.font}';try{var t=localStorage.getItem('${THEME_STORAGE_KEY}');if(${JSON.stringify(THEMES)}.indexOf(t)>=0)d.dataset.theme=t;var s=localStorage.getItem('${SURFACE_STORAGE_KEY}');if(${JSON.stringify(SURFACES)}.indexOf(s)>=0)d.dataset.surface=s;var h=localStorage.getItem('${HERO_STORAGE_KEY}');if(h)d.dataset.hero=h;var c=localStorage.getItem('${CARDS_STORAGE_KEY}');if(c==='split'||c==='aura'||c==='full')d.dataset.cards=c;var a=localStorage.getItem('${ART_STORAGE_KEY}');if(${JSON.stringify(ART_MENU)}.indexOf(a)>=0)d.dataset.art=a;var r=localStorage.getItem('${PRINT_STORAGE_KEY}');if(${JSON.stringify(PRINTS)}.indexOf(r)>=0)d.dataset.print=r;var k=localStorage.getItem('${CORNERS_STORAGE_KEY}');if(${JSON.stringify(CORNERS)}.indexOf(k)>=0)d.dataset.corners=k;var f=localStorage.getItem('${FONT_STORAGE_KEY}');if(${JSON.stringify(FONTS)}.indexOf(f)>=0)d.dataset.font=f;var i=localStorage.getItem('${ICON_STORAGE_KEY}');if(${JSON.stringify(BRAND_ICONS)}.indexOf(i)>=0)d.dataset.icon=i}catch(e){}`;

export const ThemeContext = createContext<{
  theme: ThemeName;
  setTheme: (theme: ThemeName) => void;
  surface: SurfaceStyle;
  setSurface: (style: SurfaceStyle) => void;
  hero: HeroStyle;
  setHero: (style: HeroStyle) => void;
  cards: CardStyle;
  setCards: (style: CardStyle) => void;
  art: ArtStyle;
  setArt: (style: ArtStyle) => void;
  print: PrintStyle;
  setPrint: (style: PrintStyle) => void;
  corners: CornerStyle;
  setCorners: (style: CornerStyle) => void;
  font: FontName;
  setFont: (font: FontName) => void;
  icon: string;
  setIcon: (id: string) => void;
}>({
  theme: DEFAULT_THEME,
  setTheme: () => undefined,
  surface: STYLE_DEFAULTS.surface,
  setSurface: () => undefined,
  hero: STYLE_DEFAULTS.hero,
  setHero: () => undefined,
  cards: STYLE_DEFAULTS.cards,
  setCards: () => undefined,
  art: STYLE_DEFAULTS.art,
  setArt: () => undefined,
  print: STYLE_DEFAULTS.print,
  setPrint: () => undefined,
  corners: STYLE_DEFAULTS.corners,
  setCorners: () => undefined,
  font: STYLE_DEFAULTS.font,
  setFont: () => undefined,
  icon: DEFAULT_ICON,
  setIcon: () => undefined,
});

/** Sets html[data-<name>] and remembers it. */
const persist = (
  name: 'surface' | 'hero' | 'cards' | 'art' | 'print' | 'corners' | 'font' | 'icon',
  key: string,
  value: string,
) => {
  document.documentElement.dataset[name] = value;
  try {
    localStorage.setItem(key, value);
  } catch {
    // Not saved; lasts for this page.
  }
};

export function useThemeState() {
  const [theme, setThemeState] = useState<ThemeName>(DEFAULT_THEME);
  const [surface, setSurfaceState] = useState<SurfaceStyle>(STYLE_DEFAULTS.surface);
  const [hero, setHeroState] = useState<HeroStyle>(STYLE_DEFAULTS.hero);
  const [cards, setCardsState] = useState<CardStyle>(STYLE_DEFAULTS.cards);
  const [art, setArtState] = useState<ArtStyle>(STYLE_DEFAULTS.art);
  const [print, setPrintState] = useState<PrintStyle>(STYLE_DEFAULTS.print);
  const [corners, setCornersState] = useState<CornerStyle>(STYLE_DEFAULTS.corners);
  const [font, setFontState] = useState<FontName>(STYLE_DEFAULTS.font);
  const [icon, setIconState] = useState<string>(DEFAULT_ICON);

  useEffect(() => {
    const saved = document.documentElement.dataset.theme as ThemeName | undefined;
    if (saved && THEMES.includes(saved)) setThemeState(saved);
    const {
      surface: savedSurface,
      hero: savedHero,
      cards: savedCards,
      art: savedArt,
      print: savedPrint,
      corners: savedCorners,
      font: savedFont,
      icon: savedIcon,
    } = document.documentElement.dataset;
    if (SURFACES.includes(savedSurface as SurfaceStyle)) setSurfaceState(savedSurface as SurfaceStyle);
    if (HEROES.includes(savedHero as HeroStyle)) setHeroState(savedHero as HeroStyle);
    if (CARD_STYLES.includes(savedCards as CardStyle)) setCardsState(savedCards as CardStyle);
    if (ART_MENU.includes(savedArt as ArtStyle)) setArtState(savedArt as ArtStyle);
    if (PRINTS.includes(savedPrint as PrintStyle)) setPrintState(savedPrint as PrintStyle);
    if (CORNERS.includes(savedCorners as CornerStyle)) setCornersState(savedCorners as CornerStyle);
    if (FONTS.includes(savedFont as FontName)) setFontState(savedFont as FontName);
    if (savedIcon && BRAND_ICONS.includes(savedIcon)) setIconState(savedIcon);
  }, []);

  // html[data-theme] is set before the state, so the accent read here is the new palette's.
  useEffect(() => applyIcon(icon), [icon, theme]);

  const setSurface = (next: SurfaceStyle) => {
    persist('surface', SURFACE_STORAGE_KEY, next);
    setSurfaceState(next);
  };

  const setHero = (next: HeroStyle) => {
    persist('hero', HERO_STORAGE_KEY, next);
    setHeroState(next);
  };

  const setCards = (next: CardStyle) => {
    persist('cards', CARDS_STORAGE_KEY, next);
    setCardsState(next);
  };

  const setArt = (next: ArtStyle) => {
    persist('art', ART_STORAGE_KEY, next);
    setArtState(next);
  };

  const setPrint = (next: PrintStyle) => {
    persist('print', PRINT_STORAGE_KEY, next);
    setPrintState(next);
  };

  const setCorners = (next: CornerStyle) => {
    persist('corners', CORNERS_STORAGE_KEY, next);
    setCornersState(next);
  };

  const setFont = (next: FontName) => {
    persist('font', FONT_STORAGE_KEY, next);
    setFontState(next);
  };

  const setIcon = (next: string) => {
    persist('icon', ICON_STORAGE_KEY, next);
    setIconState(next);
  };

  const setTheme = (next: ThemeName) => {
    document.documentElement.dataset.theme = next;
    try {
      localStorage.setItem(THEME_STORAGE_KEY, next);
    } catch {
      // Private mode or blocked storage: the choice lasts for this page only.
    }
    setThemeState(next);
  };

  return {
    theme,
    setTheme,
    surface,
    setSurface,
    hero,
    setHero,
    cards,
    setCards,
    art,
    setArt,
    print,
    setPrint,
    corners,
    setCorners,
    font,
    setFont,
    icon,
    setIcon,
  };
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
