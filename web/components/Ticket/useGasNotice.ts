'use client';

import { parseEther, type Address } from 'viem';

import { useCoreAccount } from '@/lib/hooks/useCoreAccount';
import { useVaultActions } from '@/lib/hooks/useVaultActions';
import { GAS_TOPUP_HYPE, gasHypeOf, gasNeedsTopUp, gasState } from '@/lib/vaults/leader';

/** The vault account's HYPE for HyperCore transfers, and the top-up anyone may send. */
export function useGasNotice(vault: Address) {
  const core = useCoreAccount(vault);
  const actions = useVaultActions(vault);
  const gas = gasState(gasHypeOf(core.data?.spot));
  return {
    gas,
    shown: gasNeedsTopUp(gas),
    pending: actions.pending,
    error: actions.error,
    topUp: () => void actions.fundCoreGas(parseEther(String(GAS_TOPUP_HYPE))),
  };
}
