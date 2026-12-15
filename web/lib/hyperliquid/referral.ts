import { ExchangeClient, HttpTransport } from '@nktkas/hyperliquid';
import { privateKeyToAccount } from 'viem/accounts';

import { isLocal, isTestnet, referralCode } from '@/lib/config/network';

import type { AgentKey } from './agentKey';

const RETRY_DELAY_MS = 5000;

/**
 * Applies the platform referral code to a vault's HyperCore account, signed by the vault's API key. The key only
 * works once HyperCore has run the vault's addApiWallet action (a few seconds after activate()), so this retries.
 * Returns false without throwing when there is no code, on the local devnet, or when HyperCore refuses (e.g. a
 * referrer is already set).
 */
export async function applyReferral(key: AgentKey, attempts = 6): Promise<boolean> {
  if (!referralCode || isLocal) return false;
  const exchange = new ExchangeClient({
    transport: new HttpTransport({ isTestnet }),
    wallet: privateKeyToAccount(key.privateKey),
  });
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      await exchange.setReferrer({ code: referralCode });
      return true;
    } catch (error) {
      if (/already/i.test(String(error)) || attempt === attempts) return false;
      await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
    }
  }
  return false;
}
