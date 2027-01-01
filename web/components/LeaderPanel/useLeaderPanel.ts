'use client';

import { useState } from 'react';
import type { Address } from 'viem';

import { useCoreAccount } from '@/lib/hooks/useCoreAccount';
import type { VaultContract } from '@/lib/vaults/contract';
import { useVaultActions } from '@/lib/hooks/useVaultActions';
import { parseAmount, USDC_DECIMALS } from '@/lib/utils/format';

/** The leader's money moves: the three amounts typed, the vault's HyperCore account, and the calls that move USDC. */
export function useLeaderPanel({ vault, details }: { vault: Address; details: VaultContract }) {
  const actions = useVaultActions(vault);
  const core = useCoreAccount(vault);
  const { state } = details;
  const [backAmount, setBackAmount] = useState('');
  const [spotAmount, setSpotAmount] = useState('');
  const [gasAmount, setGasAmount] = useState('');

  const backValue = parseAmount(backAmount, USDC_DECIMALS);
  const spotValue = parseAmount(spotAmount, USDC_DECIMALS);
  const gasValue = parseAmount(gasAmount, 18);
  const locked = actions.pending || state.emergency || !state.activated;
  const spotUsdc = core.data?.spot.find((b) => b.coin === 'USDC')?.total;

  return {
    account: core.data,
    spotUsdc,
    backAmount,
    setBackAmount,
    spotAmount,
    setSpotAmount,
    gasAmount,
    setGasAmount,
    backValue,
    spotValue,
    gasValue,
    locked,
    pending: actions.pending,
    error: actions.error,
    activate: () => actions.activate(),
    deployToCore: () => actions.deployToCore(),
    withdrawFromCore: () => actions.withdrawFromCore(backValue).then((ok) => ok && setBackAmount('')),
    moveUsdc: (toPerp: boolean) => actions.moveUsdc(spotValue, toPerp).then((ok) => ok && setSpotAmount('')),
    fundCoreGas: () => actions.fundCoreGas(gasValue).then((ok) => ok && setGasAmount('')),
  };
}
