import { useCallback } from 'react';

import { createStored } from '@/lib/hooks/useStored';

import { APP_THEME_KEY, APP_THEMES, type AppTheme } from './appThemeBoot';

export { APP_THEMES, type AppTheme };

const isTheme = (value: unknown): value is AppTheme => APP_THEMES.includes(value as AppTheme);

const useStoredTheme = createStored<AppTheme>(APP_THEME_KEY, 'graphite', isTheme);

/** The app theme: html[data-app-theme] carries it (set before paint by appThemeBootScript), the shell's tokens follow. */
export function useAppTheme(): [AppTheme, (next: AppTheme) => void] {
  const [theme, setStored] = useStoredTheme();
  const set = useCallback(
    (next: AppTheme) => {
      document.documentElement.dataset.appTheme = next;
      setStored(next);
    },
    [setStored],
  );
  return [theme, set];
}

/** How Discover lists all vaults on a desktop, and which card look it uses. */
export const DISCOVER_VIEWS = ['cards', 'table'] as const;
export const CARD_STYLES = ['leader', 'chart', 'metrics'] as const;
export type DiscoverView = (typeof DISCOVER_VIEWS)[number];
export type CardStyle = (typeof CARD_STYLES)[number];

export const useDiscoverView = createStored<DiscoverView>('openvaults:discover-view', 'cards', (v): v is DiscoverView =>
  DISCOVER_VIEWS.includes(v as DiscoverView),
);
export const useCardStyle = createStored<CardStyle>('openvaults:card-style', 'leader', (v): v is CardStyle =>
  CARD_STYLES.includes(v as CardStyle),
);
