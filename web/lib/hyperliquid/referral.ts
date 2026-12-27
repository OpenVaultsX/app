import { ExchangeClient, HttpTransport } from '@nktkas/hyperliquid';
import { privateKeyToAccount } from 'viem/accounts';

import { isLocal, isTestnet, referralCode } from '@/lib/config/network';

import type { AgentKey } from './agentKey';

const RETRY_DELAY_MS = 5000;

/** What setting the referral code came to: applied, or the reason it was not (Hyperliquid's own message when it
 *  refused). Never thrown: the caller shows it. */
export type ReferralResult = { ok: true } | { ok: false; reason: string };

const reasonOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * Applies the platform referral code to a vault's HyperCore account, signed by the vault's API key. The key only
 * works once HyperCore has run the vault's addApiWallet action (a few seconds after activate()), so this retries.
 * Reports failure with its reason instead of skipping silently (our first vault's code never landed: APP_MAP 3.2).
 */
export async function applyReferral(key: AgentKey, attempts = 6): Promise<ReferralResult> {
  if (!referralCode || isLocal) return { ok: false, reason: 'no referral code on this network' };
  const exchange = new ExchangeClient({
    transport: new HttpTransport({ isTestnet }),
    wallet: privateKeyToAccount(key.privateKey),
  });
  let reason = '';
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      await exchange.setReferrer({ code: referralCode });
      return { ok: true };
    } catch (error) {
      reason = reasonOf(error);
      if (/already/i.test(reason)) break;
      if (attempt < attempts) await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
    }
  }
  return { ok: false, reason };
}
