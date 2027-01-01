import type { Address } from 'viem';

import type { VaultContract } from '@/lib/vaults/contract';
import type { VaultHistory } from '@/lib/hooks/useVaultHistory';
import type { VaultStats } from '@/lib/vaults/stats';

export type FactsheetTab = 'positions' | 'activity' | 'depositors' | 'terms' | 'leader';
export const TABS: FactsheetTab[] = ['positions', 'activity', 'depositors', 'terms', 'leader'];

/** What every tab of the factsheet gets (FactsheetTabs passes its own props through). */
export type Props = {
  vault: Address;
  details: VaultContract;
  history: VaultHistory | undefined;
  stat: VaultStats | undefined;
  all: VaultStats[];
  user: Address | undefined;
  tab: FactsheetTab;
  onTab: (tab: FactsheetTab) => void;
};
