/** The leader studio's sections, in the sidebar's order; the section is the page's `?tab=`. */
export const STUDIO_TABS = ['overview', 'trading', 'settings'] as const;
export type StudioTab = (typeof STUDIO_TABS)[number];

export const isStudioTab = (value: string | null | undefined): value is StudioTab =>
  STUDIO_TABS.includes(value as StudioTab);

/** Sections the studio used to have, and where their content lives now (links in the wild keep working). */
const LEGACY: Record<string, StudioTab> = { share: 'overview', depositors: 'overview' };

/** The section a `?tab=` value opens: a current one as is, an old one where it moved to, anything else Overview. */
export const resolveStudioTab = (value: string | null | undefined): StudioTab =>
  isStudioTab(value) ? value : (value && LEGACY[value]) || 'overview';

export const studioHref = (vault: string, tab: StudioTab = 'overview') => `/vault/${vault}/studio?tab=${tab}`;
