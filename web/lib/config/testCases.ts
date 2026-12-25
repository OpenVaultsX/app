import type { Address, Hash } from 'viem';

import { network, type Network } from '@/lib/config/network';

/**
 * Vaults created to run the mainnet scenarios on a new factory (docs/MAINNET_RUN.md, docs/design/NO_LIST_CAPS.md
 * "mainnet test cases"). They stay ordinary vaults on-chain; the site lists them under Test cases with a note on what
 * was done in each and links to the transactions, and keeps them out of Discover's lists.
 */
export type TestCase = {
  network: Network;
  address: Address;
  /** One line: what the vault was made to show (e.g. "Withdrawal over three calls with 12 open positions"). */
  scenario: string;
  /** What was done and what came out, in plain words. */
  note: string;
  /** Transactions worth opening, each with a short label. */
  txs: { label: string; hash: Hash }[];
};

/** Filled after the new factory is live and the scenarios have run. */
export const TEST_CASES: readonly TestCase[] = [];

/** The test cases of the network the site runs on. */
export const testCases = (list: readonly TestCase[] = TEST_CASES, on: Network = network) =>
  list.filter((c) => c.network === on);

/** Whether `address` is a test-case vault on this network (kept out of Discover). */
export function isTestCase(address: string, list: readonly TestCase[] = TEST_CASES, on: Network = network): boolean {
  const key = address.toLowerCase();
  return testCases(list, on).some((c) => c.address.toLowerCase() === key);
}
