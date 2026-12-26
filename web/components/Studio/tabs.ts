/** The leader studio's sections, in the sidebar's order; the section is the page's `?tab=`. */
export const STUDIO_TABS = ['overview', 'share', 'depositors', 'settings', 'trading'] as const;
export type StudioTab = (typeof STUDIO_TABS)[number];

export const isStudioTab = (value: string | null | undefined): value is StudioTab =>
  STUDIO_TABS.includes(value as StudioTab);

export const studioHref = (vault: string, tab: StudioTab = 'overview') => `/vault/${vault}/studio?tab=${tab}`;
