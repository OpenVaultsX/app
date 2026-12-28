import type { Address } from 'viem';

import { getInfoClient } from '@/lib/hyperliquid/clients';
import { depositState, type DepositVerdict } from '@/lib/math/deposits';

/**
 * The last check before a deposit into a native Hyperliquid vault is built: a fresh `vaultDetails` read, the one rule
 * (`lib/math/deposits`) over it, and a refusal unless the verdict is `open`. A deposit HyperCore turns back sits as
 * free USDC in the user's wrapper account until they bring it back (knowledge V18), so the list's cached state is not
 * enough: the flags are read again at the moment of sending, and no answer means no transaction.
 */

/** The parts of a `vaultDetails` answer the rule reads. */
export type DetailsFlags = {
  leader: string;
  relationship: { type: string };
  isClosed: boolean;
  allowDeposits: boolean;
};

/** The verdict over a `vaultDetails` answer; `unknown` for a vault Hyperliquid does not know (null). */
export const depositStateOfDetails = (vault: Address, details: DetailsFlags | null | undefined): DepositVerdict =>
  details
    ? depositState({
        kind: 'hyperliquid',
        address: vault,
        leader: details.leader,
        relationship: details.relationship.type,
        isClosed: details.isClosed,
        allowDeposits: details.allowDeposits,
      })
    : { state: 'unknown', reason: 'unread' };

export class DepositRefused extends Error {
  readonly verdict: DepositVerdict;

  constructor(verdict: DepositVerdict) {
    super(`deposit ${verdict.state}${verdict.reason ? ` (${verdict.reason})` : ''}`);
    this.name = 'DepositRefused';
    this.verdict = verdict;
  }
}

export type DetailsReader = (vault: Address) => Promise<DetailsFlags | null>;

const readLive: DetailsReader = (vault) => getInfoClient().vaultDetails({ vaultAddress: vault });

/**
 * Reads the vault's flags now and returns the verdict when it is `open`; throws `DepositRefused` otherwise, including
 * when the read fails or Hyperliquid does not know the vault (`unknown`: never sent as if open).
 */
export async function requireDepositOpen(vault: Address, read: DetailsReader = readLive): Promise<DepositVerdict> {
  let verdict: DepositVerdict;
  try {
    verdict = depositStateOfDetails(vault, await read(vault));
  } catch {
    verdict = { state: 'unknown', reason: 'unread' };
  }
  if (verdict.state !== 'open') throw new DepositRefused(verdict);
  return verdict;
}

export const isDepositRefused = (error: unknown): error is DepositRefused => error instanceof DepositRefused;
