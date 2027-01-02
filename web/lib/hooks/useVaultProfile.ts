'use client';

import { useTranslations } from 'next-intl';
import type { Address, Hash } from 'viem';
import { useConfig, useReadContracts } from 'wagmi';
import { getAccount, getPublicClient, writeContract } from 'wagmi/actions';

import { SMALL_BLOCK_GAS } from '@/lib/config/constants';
import { chain, deployment, factoryAt } from '@/lib/config/network';
import { VaultProfileRegistry, VaultProfiles } from '@/lib/contracts';
import {
  entriesToSave,
  legacyProfile,
  profileFromEntries,
  splitBySize,
  type ProfileEntry,
  type ProfileFormValues,
  type VaultProfile,
} from '@/lib/types/profile';

import { useFactoryVault } from './useFactoryVault';
import { useTx } from './useTx';

/** VaultProfileRegistry: the profiles of every factory's vaults. Undefined where it is not deployed (showcases off). */
export const profileRegistryAddress: Address | undefined = deployment?.profileRegistry;

/**
 * Legacy fallback, until `script/ImportProfiles.s.sol` has copied the earlier platforms' profiles into the registry
 * (docs/DEPLOY.md 6.9): a vault with no key in the registry is looked up in its own factory's VaultProfiles store.
 * Set it to false (and drop `vaultProfiles` from the deployment files) once the import is done.
 */
const LEGACY_FALLBACK = true;
const legacyStoreOf = (factory: Address | undefined): Address | undefined =>
  LEGACY_FALLBACK ? factoryAt(factory)?.vaultProfiles : undefined;

type ProfileTarget = { address: Address; factory?: Address };
type ProfileRead = readonly [readonly ProfileEntry[], bigint];

/**
 * The profiles of several vaults: one multicall on the registry (`profile(vault)` per vault), then one on the legacy
 * stores for the vaults that have nothing there yet. `data` is undefined until the registry answered; an item is the
 * profile, null for none, undefined while its legacy read is still out. Query-like for the sync status (fromQuery).
 */
export function useProfiles(vaults: readonly ProfileTarget[], enabled = true) {
  const registry = useReadContracts({
    contracts: vaults.map((v) => ({
      address: profileRegistryAddress,
      abi: VaultProfileRegistry.profile,
      functionName: 'profile' as const,
      args: [v.address] as const,
      chainId: chain.id,
    })),
    query: {
      enabled: enabled && Boolean(profileRegistryAddress) && vaults.length > 0,
      staleTime: 60_000,
      refetchInterval: 60_000,
    },
  });
  const fromRegistry = vaults.map((_, i): VaultProfile | null | undefined => {
    const read = registry.data?.[i];
    if (!read || read.status !== 'success') return undefined;
    const [entries, updatedAt] = read.result as ProfileRead;
    return profileFromEntries(entries, updatedAt);
  });

  const legacyTargets = vaults.flatMap((v, i) => {
    const store = fromRegistry[i] === null ? legacyStoreOf(v.factory) : undefined;
    return store ? [{ index: i, store, vault: v.address }] : [];
  });
  const legacy = useReadContracts({
    contracts: legacyTargets.map((t) => ({
      address: t.store,
      abi: VaultProfiles.profile,
      functionName: 'profile' as const,
      args: [t.vault] as const,
      chainId: chain.id,
    })),
    query: { enabled: enabled && legacyTargets.length > 0, staleTime: 120_000 },
  });
  const fromLegacy = new Map<number, VaultProfile | null | undefined>();
  legacyTargets.forEach((t, k) => {
    const read = legacy.data?.[k];
    if (!read) return fromLegacy.set(t.index, undefined);
    const raw = read.status === 'success' ? (read.result as VaultProfile) : undefined;
    fromLegacy.set(t.index, raw === undefined ? null : legacyProfile(raw));
  });

  const data = registry.data
    ? vaults.map((_, i) => (fromLegacy.has(i) ? fromLegacy.get(i) : fromRegistry[i]))
    : undefined;
  return {
    data,
    isFetching: registry.isFetching || legacy.isFetching,
    isError: registry.isError,
    dataUpdatedAt: registry.dataUpdatedAt,
    isLoading: registry.isLoading || (legacyTargets.length > 0 && legacy.isLoading),
    error: registry.error,
  };
}

/** The showcase text of `vault`: null when it has none, undefined while loading. */
export function useVaultProfile(vault: Address) {
  const { factory } = useFactoryVault(vault);
  const read = useProfiles([{ address: vault, factory: factory?.address }]);
  const found = read.data?.[0];
  const profile: VaultProfile | null | undefined = found === undefined ? undefined : found;
  return {
    profile,
    available: Boolean(profileRegistryAddress),
    isLoading: Boolean(profileRegistryAddress) && read.isLoading,
    error: read.error,
  };
}

/** Margin left under a small block for the transaction's own cost (base fee, calldata). */
const BLOCK_MARGIN = 100_000n;
const GAS_CAP = SMALL_BLOCK_GAS - BLOCK_MARGIN;

/** The leader's writes to the registry, each through useTx (Terms gate, receipt, refresh). */
export function useVaultProfileActions(vault: Address) {
  const config = useConfig();
  const tx = useTx();
  const t = useTranslations('Tx');
  const base = {
    address: profileRegistryAddress as Address,
    abi: [...VaultProfileRegistry.set, ...VaultProfileRegistry.clear],
    chainId: chain.id,
  } as const;

  const estimate = async (functionName: 'set' | 'clear', args: readonly unknown[]): Promise<bigint | undefined> => {
    try {
      const client = getPublicClient(config, { chainId: chain.id });
      return await client?.estimateContractGas({
        ...base,
        functionName,
        args,
        account: getAccount(config).address,
      } as never);
    } catch {
      // The wallet estimates again and shows the revert reason.
      return undefined;
    }
  };

  /**
   * Sent with the estimate plus 20%, but never more than a small block holds: lib/contracts/write.ts adds 30% for
   * HyperCore bridging, which a profile does not do, and a limit above 3M would leave a long profile for big blocks.
   */
  const send = async (functionName: 'set' | 'clear', args: readonly unknown[]): Promise<Hash> => {
    const parameters = { ...base, functionName, args } as never;
    const estimated = await estimate(functionName, args);
    const gas = estimated
      ? estimated >= GAS_CAP
        ? estimated
        : (estimated * 12n) / 10n > GAS_CAP
          ? GAS_CAP
          : (estimated * 12n) / 10n
      : undefined;
    return writeContract(config, (gas ? { ...(parameters as object), gas } : parameters) as never);
  };

  /**
   * Writes the fields that differ from `current` (the saved profile as form values, null for a new one). One
   * transaction; two when the estimate does not fit a small block (the largest value first, then the rest).
   */
  const save = async (values: ProfileFormValues, current: ProfileFormValues | null) => {
    const entries = entriesToSave(values, current);
    if (entries.length === 0) return true;
    const whole = await estimate('set', [vault, entries]);
    const parts = whole !== undefined && whole > GAS_CAP && entries.length > 1 ? splitBySize(entries) : [entries];
    for (const [i, part] of parts.entries()) {
      const label = parts.length > 1 ? t('saveProfile.part', { n: i + 1, of: parts.length }) : t('saveProfile.title');
      if (!(await tx.run(() => send('set', [vault, part]), { title: label }))) return null;
    }
    return true;
  };

  return {
    ...tx,
    save,
    clear: () => tx.run(() => send('clear', [vault]), { title: t('clearProfile.title') }),
  };
}
