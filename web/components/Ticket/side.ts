import type { Address } from 'viem';

import type { UserPosition, VaultContract } from '@/lib/vaults/contract';

/** What each side of the ticket (DepositSide, WithdrawSide) gets from the Ticket. */
export type SideProps = {
  vault: Address;
  details: VaultContract;
  position: UserPosition | null;
  user: Address | undefined;
  /** The side of quotePrices this form trades at (USDC per share, 18 decimals). */
  price: bigint;
};

/** The amount shortcuts under each field, in percent of the balance (100: Max / All). */
export const QUICK_PCTS = [25, 50, 75, 100] as const;
