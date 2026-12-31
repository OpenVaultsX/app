import { type Address } from 'viem';

import { AGENT_WITHDRAW_MARKETS } from '@/lib/config/constants';
import { useCoreAccount } from '@/lib/hooks/useCoreAccount';
import { useMarkets } from '@/lib/hooks/useMarkets';
import { closeMarketsFor } from '@/lib/vaults/quotes';

/**
 * The perp markets a `processWithdrawal` lists for the closing round it may send (review 14, R14-1): the vault's
 * open positions, largest first, at most MAX_WITHDRAW_MARKETS, sorted as the contract wants them. The contract checks
 * the list as a withdrawal's; a public vault ignores it and closes its own active set.
 */
export function useCloseList(vault: Address): readonly number[] {
  const core = useCoreAccount(vault);
  const markets = useMarkets();
  return closeMarketsFor(core.data, markets.data ?? [], AGENT_WITHDRAW_MARKETS).markets;
}
