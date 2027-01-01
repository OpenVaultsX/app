'use client';

import { zeroAddress, type Address } from 'viem';
import { useRef } from 'react';
import { useAccount, useReadContracts } from 'wagmi';

import { usdcAddress } from '@/lib/config/network';
import { erc20Abi, OpenVault } from '@/lib/contracts';
import { fromQuery } from '@/lib/sync/status';
import { parseVaultContract, vaultContractReads, type UserPosition, type VaultContract } from '@/lib/vaults/contract';

/** What one vault's contract says (its state, terms and NAV) and the connected wallet's position in it: the contract
 *  reads of the vault pages. The vault's record from the data sources is lib/data's `useVault`. */
export function useVaultContract(vault: Address) {
  const { address: user } = useAccount();
  const contract = { address: vault } as const;

  const vaultReads = useReadContracts({
    contracts: vaultContractReads(vault),
    query: { refetchInterval: 10_000 },
  });

  const account = user ?? zeroAddress;
  const userReads = useReadContracts({
    contracts: [
      { ...contract, abi: OpenVault.balanceOf, functionName: 'balanceOf', args: [account] },
      { address: usdcAddress, abi: erc20Abi, functionName: 'balanceOf', args: [account] },
      { address: usdcAddress, abi: erc20Abi, functionName: 'allowance', args: [account, vault] },
      { ...contract, abi: OpenVault.entryPrice, functionName: 'entryPrice', args: [account] },
      { ...contract, abi: OpenVault.locked, functionName: 'locked', args: [account] },
    ],
    query: { enabled: Boolean(user), refetchInterval: 10_000 },
  });

  // A refetch the RPC refused (rate limit, a lagging node) must not blank a vault that has loaded: keep the last good
  // read until a new one arrives.
  const lastDetails = useRef<VaultContract | null>(null);
  const fresh = parseVaultContract(vaultReads.data);
  if (fresh) lastDetails.current = fresh;
  const details = fresh ?? lastDetails.current;

  let position: UserPosition | null = null;
  const [shares, usdcBalance, usdcAllowance, entryPrice, locked] = userReads.data ?? [];
  // `locked` may fail on a vault of an earlier implementation: nothing locked then.
  if (
    shares?.status === 'success' &&
    usdcBalance?.status === 'success' &&
    usdcAllowance?.status === 'success' &&
    entryPrice?.status === 'success'
  ) {
    position = {
      shares: shares.result,
      locked: locked?.status === 'success' ? locked.result : 0n,
      usdcBalance: usdcBalance.result,
      usdcAllowance: usdcAllowance.result,
      entryPrice: entryPrice.result,
    };
  }

  return {
    details,
    position,
    user,
    isLoading: vaultReads.isLoading,
    error: details ? null : vaultReads.error,
    /** The vault's contract reads as a source state for the sync status (lib/sync/status). */
    sync: fromQuery(vaultReads),
  };
}
