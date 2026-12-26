/** The app's four dark themes (components/AppShell/AppShell.module.scss sets each one's tokens). Graphite is the
 *  landing page's palette, so the landing and the app read as one product. Server-safe: the layout imports it. */
export const APP_THEMES = ['graphite', 'midnight', 'gold', 'forest'] as const;
export type AppTheme = (typeof APP_THEMES)[number];

export const APP_THEME_KEY = 'openvaults:app-theme';

/** Runs before React hydrates (inlined in the layout's <head>): the stored app theme paints first, no flash of the
 *  default. Storage blocked or a stale value: the default. */
export const appThemeBootScript = `try{var a=JSON.parse(localStorage.getItem('${APP_THEME_KEY}'));if(${JSON.stringify(APP_THEMES)}.indexOf(a)>=0)document.documentElement.dataset.appTheme=a}catch(e){}`;
