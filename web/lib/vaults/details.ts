import { zeroAddress, type Address } from 'viem';

import { openVaultAbi } from '@/lib/contracts';
import type { VaultDetails } from '@/lib/hooks/useVault';
import type { VaultStateResult } from '@/lib/hooks/useVaults';

/** The vault reads behind VaultDetails, in the order `parseVaultDetails` expects. Shared by the page and the tests. */
export const VAULT_DETAIL_READS = [
  'name',
  'symbol',
  'state',
  'netAssets',
  'sharePrice',
  'performanceFeeBps',
  'entryFeeBps',
  'closeFeeBps',
  'minLeaderShareBps',
  'maxDrawdownBps',
  'closeSlippageBps',
  'priceBandBps',
  'maxOrderNotionalBps',
  'builder',
  'lists',
  'platformEntryFeeBps',
  'lockupSeconds',
  'liquidityBufferBps',
] as const;

export const vaultDetailContracts = (vault: Address) =>
  VAULT_DETAIL_READS.map((functionName) => ({ address: vault, abi: openVaultAbi, functionName }) as const);

type Read = { status: 'success'; result: unknown } | { status: 'failure'; error: unknown };

/** VaultDetails from the results of `vaultDetailContracts`; null until `state` is read. */
export function parseVaultDetails(data: readonly Read[] | undefined): VaultDetails | null {
  if (!data || data[2]?.status !== 'success') return null;
  const result = <T>(i: number, fallback: T) => (data[i].status === 'success' ? (data[i].result as T) : fallback);
  return {
    name: result(0, ''),
    symbol: result(1, ''),
    state: data[2].result as VaultStateResult,
    netAssets: result<bigint | null>(3, null),
    sharePrice: result<bigint | null>(4, null),
    performanceFeeBps: result(5, 0),
    entryFeeBps: result(6, 0),
    closeFeeBps: result(7, 0),
    minLeaderShareBps: result(8, 0),
    maxDrawdownBps: result(9, 0),
    closeSlippageBps: result(10, 0),
    priceBandBps: result(11, 0),
    maxOrderNotionalBps: result(12, 0),
    builder: result(13, zeroAddress as Address),
    markets: result<readonly [readonly number[], ...unknown[]] | null>(14, null)?.[0] ?? [],
    platformEntryFeeBps: result(15, 0),
    lockupSeconds: result(16, 0),
    liquidityBufferBps: result(17, 0),
  };
}
