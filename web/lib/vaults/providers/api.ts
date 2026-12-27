import type { LeaderData } from '../detail';
import { ourDetail } from './ours';
import type { OurDetailInput, VaultProvider } from './types';

/** The referral state of an API vault's account (V11: a code cuts its fees by 4%; set by the API key). */
export function referralState(referral: OurDetailInput['referral']): LeaderData['referral'] {
  if (!referral?.enabled) return { status: 'off' };
  if (referral.code) return { status: 'set', code: referral.code };
  if (referral.code === null) return { status: 'missing' };
  return { status: 'loading' };
}

/**
 * API (Agent) vaults: the contract knows money in and out, shares, NAV and the tracked lists, but cannot see orders or
 * fills, so the HyperCore account is the only source of trading data; and the leader's key sets the referral code.
 */
export const apiProvider: VaultProvider<OurDetailInput> = {
  kind: 'api',
  detail: (input) => ({ ...ourDetail('api', input), leader: { referral: referralState(input.referral) } }),
};
