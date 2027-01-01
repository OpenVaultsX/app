'use client';

import { useReadContract } from 'wagmi';

import { chain, deployment } from '@/lib/config/network';
import { VaultFactory } from '@/lib/contracts';

/** What the current VaultFactory says about itself, for the site's maintenance notice. */
export type FactoryStatus = {
  /** `creationPaused()`: the platform Safe has paused vault creation. Existing vaults are unaffected. */
  creationPaused: boolean;
};

/** The part of a wagmi read this selector looks at. */
export type FactoryRead = { data: boolean | undefined; isError: boolean };

/**
 * The factory's status from one read of `creationPaused`. Only a successful answer that says `true` is a pause:
 * before the chain has answered, and when the read fails, the site shows nothing (the chain is the only source of
 * truth here; there is no flag of the site's own).
 */
export function factoryStatus(read: FactoryRead): FactoryStatus {
  return { creationPaused: !read.isError && read.data === true };
}

/** The current factory's status, read live and refreshed every minute; nothing paused until the chain has answered. */
export function useFactoryStatus(): FactoryStatus {
  const read = useReadContract({
    address: deployment?.factory,
    abi: VaultFactory.creationPaused,
    functionName: 'creationPaused',
    chainId: chain.id,
    query: { enabled: Boolean(deployment?.factory), staleTime: 60_000, refetchInterval: 60_000 },
  });
  return factoryStatus(read);
}
