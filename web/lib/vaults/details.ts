import { parseAbi, zeroAddress, type Abi, type Address } from 'viem';

import { openVaultAbi } from '@/lib/contracts';
import type { VaultDetails } from '@/lib/hooks/useVault';
import type { VaultStateResult } from '@/lib/hooks/useVaults';
import { vaultFeatures } from '@/lib/vaults/features';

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
  'priceBandBps',
  'maxOrderNotionalBps',
  'builder',
  'lists',
  'platformEntryFeePpm',
  'lockupSeconds',
  'liquidityBufferBps',
  // Vaults of an earlier platform answer these instead of / in addition to the above (lib/vaults/features).
  'platformEntryFeeBps',
  // The factory the vault was created on: its platform tunables are the ones the vault reads.
  'factory',
] as const;

/** Getters of earlier implementations that the current ABI no longer has: read with their own fragment, since a read
 *  encoded from an ABI without the function fails before it reaches the chain. */
const legacyAbi = parseAbi(['function platformEntryFeeBps() view returns (uint16)']);
const LEGACY_READS: ReadonlySet<string> = new Set(['platformEntryFeeBps']);

/** The ABI widened to `Abi`: wagmi's result typing over this many reads is deeper than tsc allows, and
 *  `parseVaultDetails` reads each result by position anyway. */
export const vaultDetailContracts = (vault: Address) =>
  VAULT_DETAIL_READS.map((functionName) => ({
    address: vault,
    abi: (LEGACY_READS.has(functionName) ? legacyAbi : openVaultAbi) as Abi,
    functionName,
  }));

type Read = { status: 'success'; result: unknown } | { status: 'failure'; error: unknown };

/** VaultDetails from the results of `vaultDetailContracts`; null until `state` is read. */
export function parseVaultDetails(data: readonly Read[] | undefined): VaultDetails | null {
  if (!data || data[2]?.status !== 'success') return null;
  const result = <T>(i: number, fallback: T) => (data[i]?.status === 'success' ? (data[i].result as T) : fallback);
  // The probe: only the referral platform's vaults keep the platform entry fee in millionths.
  const referralPlatform = data[14]?.status === 'success';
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
    priceBandBps: result(10, 0),
    maxOrderNotionalBps: result(11, 0),
    builder: result(12, zeroAddress as Address),
    markets: result<readonly [readonly number[], ...unknown[]] | null>(13, null)?.[0] ?? [],
    // An earlier vault's fee in basis points, shown in the same unit (1 bp = 100 ppm).
    platformEntryFeePpm: referralPlatform ? result(14, 0) : result(17, 0) * 100,
    lockupSeconds: result(15, 0),
    liquidityBufferBps: result(16, 0),
    features: vaultFeatures(referralPlatform),
    factory: result<Address | null>(18, null),
  };
}
