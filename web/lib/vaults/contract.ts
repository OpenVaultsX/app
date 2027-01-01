import { parseAbi, zeroAddress, type Abi, type Address } from 'viem';

import { openVaultAbi } from '@/lib/contracts';
import { vaultFeatures, type VaultFeatures } from '@/lib/vaults/features';

/**
 * What one vault's contract says: its state, terms and NAV (`VaultContract`, read by lib/hooks/useVaultContract) and
 * the connected wallet's position in it. Not to be confused with lib/data's `VaultRecord` (what a data source knows of
 * a vault) or `VaultDetail` (the page's chart and account), nor with `VaultStats` (the figures of the lists).
 */

/** Mirrors VaultState in contracts/src/types/VaultTypes.sol. */
export type VaultStateResult = {
  leader: Address;
  mode: number;
  activated: boolean;
  emergency: boolean;
  agent: Address;
  totalSupply: bigint;
  checkpointPrice: bigint;
  checkpointAt: bigint;
  lockedShares: bigint;
  idleAssets: bigint;
  nextWithdrawalId: bigint;
  /** Deposited USDC whose shares are not minted yet (kept apart on HyperEVM, not in the NAV). */
  /** When the emergency stop started (0: running). */
  emergencyAt: bigint;
};

export type VaultContract = {
  name: string;
  symbol: string;
  state: VaultStateResult;
  netAssets: bigint | null;
  sharePrice: bigint | null;
  performanceFeeBps: number;
  entryFeeBps: number;
  /** Platform fee on deposits, in millionths (1 = 0.0001%), sent to the FeeRouter (less the referrer's part). An
   *  earlier platform's vault keeps it in basis points; it is shown here in millionths all the same. */
  platformEntryFeePpm: number;
  closeFeeBps: number;
  minLeaderShareBps: number;
  maxDrawdownBps: number;
  priceBandBps: number;
  maxOrderNotionalBps: number;
  builder: Address;
  markets: readonly number[];
  /** Seconds a depositor's shares stay locked after their latest deposit (0: never). */
  lockupSeconds: number;
  /** Share of the NAV kept as USDC on HyperEVM for instant withdrawals, in bps. */
  liquidityBufferBps: number;
  /** What this vault's implementation supports (a vault of an earlier factory lacks the referral platform's). */
  features: VaultFeatures;
  /** The VaultFactory it was created on (whose platform tunables it reads); null until read. */
  factory: Address | null;
};

export type UserPosition = {
  /** The wallet's share balance, and the part of it locked in the withdrawal queue (`locked`, 0 on a vault that keeps
   *  none): a new withdrawal may take only the rest (OpenVaultQueue._quoteRequest). */
  shares: bigint;
  locked: bigint;
  /** Average price paid per share (18 decimals): the performance fee is due on the gain above it. */
  entryPrice: bigint;
  usdcBalance: bigint;
  usdcAllowance: bigint;
};

/** The vault's withdrawal fee to the platform (`closeFeeBps`) when it has one; null at 0, where the pages show no row
 *  (the create form leaves it at 0 unless the leader sets it under More settings). */
export const withdrawalFeeBps = (contract: Pick<VaultContract, 'closeFeeBps'>): number | null =>
  contract.closeFeeBps > 0 ? contract.closeFeeBps : null;

/** The vault reads behind VaultContract (`parseVaultContract` finds each result by its name here). Shared by the page
 *  and the tests. */
export const VAULT_CONTRACT_READS = [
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
 *  `parseVaultContract` reads each result by its name anyway. */
export const vaultContractReads = (vault: Address) =>
  VAULT_CONTRACT_READS.map((functionName) => ({
    address: vault,
    abi: (LEGACY_READS.has(functionName) ? legacyAbi : openVaultAbi) as Abi,
    functionName,
  }));

type Read = { status: 'success'; result: unknown } | { status: 'failure'; error: unknown };
type ContractRead = (typeof VAULT_CONTRACT_READS)[number];

/** VaultContract from the results of `vaultContractReads`; null until `state` is read. */
export function parseVaultContract(data: readonly Read[] | undefined): VaultContract | null {
  const at = (name: ContractRead) => data?.[VAULT_CONTRACT_READS.indexOf(name)];
  const state = at('state');
  if (state?.status !== 'success') return null;
  const read = <T>(name: ContractRead, fallback: T): T => {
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
