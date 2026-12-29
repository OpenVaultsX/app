import type { Address } from 'viem';

/**
 * Whether an address from a link is a vault one of this site's factories created. Anyone can deploy a copy of the
 * vault contract (or a contract that only looks like one) with their own fee router and send its link; only a
 * factory's `isVault` tells them apart. Anything but a confirmed `true` keeps deposits and the terminal closed.
 */
export type FactoryCheck = 'loading' | 'vault' | 'notVault' | 'failed';

/** One factory's `isVault(vault)` answer, as wagmi reports it. */
export type FactoryRead = { factory: Address; isPending: boolean; isError: boolean; data: boolean | undefined };

/**
 * The check over every factory the site reads (the current platform's first): `vault` with the factory that confirms
 * it as soon as one does; `loading` while one still may; `failed` when none did and one could not answer (or there
 * is no factory at all); `notVault` when every factory answered no.
 */
export const factoryCheck = (reads: readonly FactoryRead[]): { check: FactoryCheck; factory?: Address } => {
  const confirmed = reads.find((r) => !r.isPending && !r.isError && r.data === true);
  if (confirmed) return { check: 'vault', factory: confirmed.factory };
  if (reads.some((r) => !r.isError && r.isPending)) return { check: 'loading' };
  if (!reads.length || reads.some((r) => r.isError)) return { check: 'failed' };
  return { check: 'notVault' };
};
