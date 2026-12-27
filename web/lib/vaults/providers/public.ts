import { ourDetail } from './ours';
import type { OurDetailInput, VaultProvider } from './types';

/**
 * Public (Strict) vaults: every order goes through the contract, so the contract is complete for money, shares and
 * rules; trading data still comes from the vault's HyperCore account. No API key, so no referral code to set.
 */
export const publicProvider: VaultProvider<OurDetailInput> = {
  kind: 'public',
  detail: (input) => ourDetail('public', input),
};
