/**
 * Whether an address from a link is a vault this site's factory created. Anyone can deploy a copy of the vault
 * contract (or a contract that only looks like one) with their own fee router and send its link; only the factory's
 * `isVault` tells them apart. Anything but a confirmed `true` keeps deposits and the terminal closed.
 */
export type FactoryCheck = 'loading' | 'vault' | 'notVault' | 'failed';

export const factoryCheck = (read: {
  factory: string | undefined;
  isPending: boolean;
  isError: boolean;
  data: boolean | undefined;
}): FactoryCheck => {
  if (!read.factory || read.isError) return 'failed';
  if (read.isPending) return 'loading';
  return read.data === true ? 'vault' : 'notVault';
};
