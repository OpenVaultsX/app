import { parseAbi, zeroAddress, type Abi, type Address } from 'viem';

import { openVaultAbi } from '@/lib/contracts';
import type { VaultDetails } from '@/lib/hooks/useVault';
import type { VaultStateResult } from '@/lib/hooks/useVaults';
import { vaultFeatures } from '@/lib/vaults/features';

/** The vault reads behind VaultDetails (`parseVaultDetails` finds each result by its name here). Shared by the page and
 *  the tests. */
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
 *  `parseVaultDetails` reads each result by its name anyway. */
export const vaultDetailContracts = (vault: Address) =>
  VAULT_DETAIL_READS.map((functionName) => ({
    address: vault,
    abi: (LEGACY_READS.has(functionName) ? legacyAbi : openVaultAbi) as Abi,
    functionName,
  }));

type Read = { status: 'success'; result: unknown } | { status: 'failure'; error: unknown };
type DetailRead = (typeof VAULT_DETAIL_READS)[number];

/** VaultDetails from the results of `vaultDetailContracts`; null until `state` is read. */
export function parseVaultDetails(data: readonly Read[] | undefined): VaultDetails | null {
  const at = (name: DetailRead) => data?.[VAULT_DETAIL_READS.indexOf(name)];
  const state = at('state');
  if (state?.status !== 'success') return null;
  const read = <T>(name: DetailRead, fallback: T): T => {
    const answer = at(name);
    return answer?.status === 'success' ? (answer.result as T) : fallback;
  };
  // The probe: only the referral platform's vaults keep the platform entry fee in millionths.
  const referralPlatform = at('platformEntryFeePpm')?.status === 'success';
  return {
    name: read('name', ''),
    symbol: read('symbol', ''),
    state: state.result as VaultStateResult,
    netAssets: read<bigint | null>('netAssets', null),
    sharePrice: read<bigint | null>('sharePrice', null),
    performanceFeeBps: read('performanceFeeBps', 0),
    entryFeeBps: read('entryFeeBps', 0),
    closeFeeBps: read('closeFeeBps', 0),
    minLeaderShareBps: read('minLeaderShareBps', 0),
    maxDrawdownBps: read('maxDrawdownBps', 0),
    priceBandBps: read('priceBandBps', 0),
    maxOrderNotionalBps: read('maxOrderNotionalBps', 0),
    builder: read('builder', zeroAddress as Address),
    markets: read<readonly [readonly number[], ...unknown[]] | null>('lists', null)?.[0] ?? [],
    // An earlier vault's fee in basis points, shown in the same unit (1 bp = 100 ppm).
    platformEntryFeePpm: referralPlatform ? read('platformEntryFeePpm', 0) : read('platformEntryFeeBps', 0) * 100,
    lockupSeconds: read('lockupSeconds', 0),
    liquidityBufferBps: read('liquidityBufferBps', 0),
    features: vaultFeatures(referralPlatform),
    factory: read<Address | null>('factory', null),
  };
}
