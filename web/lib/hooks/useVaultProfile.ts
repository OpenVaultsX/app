'use client';

import { useTranslations } from 'next-intl';
import type { Address, Hash } from 'viem';
import { useConfig, useReadContract } from 'wagmi';
import { getAccount, getPublicClient, writeContract } from 'wagmi/actions';

import { SMALL_BLOCK_GAS } from '@/lib/config/constants';
import { chain, deployment } from '@/lib/config/network';
import { vaultProfilesAbi } from '@/lib/contracts';
import { toProfileArg, type ProfileFormValues, type VaultProfile } from '@/lib/types/profile';

import { useFactoryVault } from './useFactoryVault';
import { useTx } from './useTx';

/** VaultProfiles of the current platform; undefined where it is not deployed (the showcase is then off). */
export const vaultProfilesAddress: Address | undefined = deployment?.vaultProfiles;

/**
 * The VaultProfiles that holds `vault`'s profile: each is bound to one factory (`setProfile` checks `isVault` there),
 * so a vault of an earlier platform keeps its profile in that platform's. Undefined while the factory is unknown, or
 * when that platform has none.
 */
function useProfilesOf(vault: Address): Address | undefined {
  const { factory } = useFactoryVault(vault);
  return factory?.vaultProfiles;
}

/** The showcase text of `vault` from its platform's VaultProfiles: null when it has none, undefined while loading. */
export function useVaultProfile(vault: Address) {
  const profiles = useProfilesOf(vault);
  const read = useReadContract({
    address: profiles,
    abi: vaultProfilesAbi,
    functionName: 'profile',
    args: [vault],
    chainId: chain.id,
    query: { enabled: Boolean(profiles), refetchInterval: 60_000 },
  });
  const raw = read.data as VaultProfile | undefined;
  const profile: VaultProfile | null | undefined = raw === undefined ? undefined : raw.name === '' ? null : raw;
  return {
    profile,
    available: Boolean(profiles),
    isLoading: Boolean(profiles) && read.isLoading,
    error: read.error,
  };
}

/** Margin left under a small block for the transaction's own cost (base fee, calldata). */
const BLOCK_MARGIN = 100_000n;

/** The leader's writes to VaultProfiles, each through useTx (Terms gate, receipt, refresh). */
export function useVaultProfileActions(vault: Address) {
  const config = useConfig();
  const tx = useTx();
  const t = useTranslations('Tx');
  const base = { address: useProfilesOf(vault) as Address, abi: vaultProfilesAbi, chainId: chain.id } as const;

  /**
   * Sent with the estimate plus 20%, but never more than a small block holds: lib/contracts/write.ts adds 30% for
   * HyperCore bridging, which a profile does not do, and a limit above 3M would leave a long profile for big blocks.
   */
  const send = async (functionName: 'setProfile' | 'clearProfile', args: readonly unknown[]): Promise<Hash> => {
    const parameters = { ...base, functionName, args } as never;
    let gas: bigint | undefined;
    try {
      const client = getPublicClient(config, { chainId: chain.id });
      const estimate = await client?.estimateContractGas({
        ...(parameters as object),
        account: getAccount(config).address,
      } as never);
      if (estimate) {
        const cap = SMALL_BLOCK_GAS - BLOCK_MARGIN;
        gas = estimate >= cap ? estimate : (estimate * 12n) / 10n > cap ? cap : (estimate * 12n) / 10n;
      }
    } catch {
      // The wallet estimates again and shows the revert reason.
      gas = undefined;
    }
    return writeContract(config, (gas ? { ...(parameters as object), gas } : parameters) as never);
  };

  return {
    ...tx,
    save: (values: ProfileFormValues) =>
      tx.run(() => send('setProfile', [vault, toProfileArg(values)]), { title: t('saveProfile.title') }),
    clear: () => tx.run(() => send('clearProfile', [vault]), { title: t('clearProfile.title') }),
  };
}
