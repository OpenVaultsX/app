import { createStored } from '@/lib/hooks/useStored';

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
