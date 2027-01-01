'use client';

import { zeroAddress, type Address } from 'viem';
import { useRef } from 'react';
import { useAccount, useReadContracts } from 'wagmi';

import { usdcAddress } from '@/lib/config/network';
import { erc20Abi, OpenVault } from '@/lib/contracts';
import { fromQuery } from '@/lib/sync/status';
import { parseVaultDetails, vaultDetailContracts } from '@/lib/vaults/details';
import type { VaultFeatures } from '@/lib/vaults/features';

import type { VaultStateResult } from './useVaults';

export type VaultDetails = {
  name: string;
  symbol: string;
  state: VaultStateResult;
  netAssets: bigint | null;
  sharePrice: bigint | null;
  performanceFeeBps: number;
  entryFeeBps: number;
  /** Platform fee on deposits, in millionths (1 = 0.0001%), sent to the FeeRouter (less the referrer's part). An
   *  earlier platform's vault keeps it in basis points; it is shown here in millionths all the same. */
  platformEntryFeePpm: number;
  closeFeeBps: number;
  minLeaderShareBps: number;
  maxDrawdownBps: number;
  priceBandBps: number;
  maxOrderNotionalBps: number;
  builder: Address;
  markets: readonly number[];
  /** Seconds a depositor's shares stay locked after their latest deposit (0: never). */
  lockupSeconds: number;
  /** Share of the NAV kept as USDC on HyperEVM for instant withdrawals, in bps. */
  liquidityBufferBps: number;
  /** What this vault's implementation supports (a vault of an earlier factory lacks the referral platform's). */
  features: VaultFeatures;
  /** The VaultFactory it was created on (whose platform tunables it reads); null until read. */
  factory: Address | null;
};

export type UserPosition = {
  /** The wallet's share balance, and the part of it locked in the withdrawal queue (`locked`, 0 on a vault that keeps
   *  none): a new withdrawal may take only the rest (OpenVaultQueue._quoteRequest). */
  shares: bigint;
  locked: bigint;
  /** Average price paid per share (18 decimals): the performance fee is due on the gain above it. */
  entryPrice: bigint;
  usdcBalance: bigint;
  usdcAllowance: bigint;
};

/** Everything the vault page shows about one vault and the connected wallet's position in it. */
export function useVault(vault: Address) {
  const { address: user } = useAccount();
  const contract = { address: vault } as const;

  const vaultReads = useReadContracts({
    contracts: vaultDetailContracts(vault),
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
  const lastDetails = useRef<VaultDetails | null>(null);
  const fresh = parseVaultDetails(vaultReads.data);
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
