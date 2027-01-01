import { BaseError, decodeErrorResult, parseAbi, toFunctionSelector, type Abi, type Hex } from 'viem';
import { formatAbiItem } from 'viem/utils';

import {
  feeRouterAbi,
  openVaultAbi,
  vaultAccountAbi,
  vaultAccountFactoryAbi,
  vaultFactoryAbi,
  vaultProfileRegistryAbi,
  vaultProfilesAbi,
} from './index';

/** OpenZeppelin v5 token errors, which our ABIs only partly list (USDC is a separate contract). */
const tokenErrors = parseAbi([
  'error ERC20InsufficientBalance(address sender, uint256 balance, uint256 needed)',
  'error ERC20InsufficientAllowance(address spender, uint256 allowance, uint256 needed)',
]);

const knownErrors = [
  ...tokenErrors,
  ...[
    openVaultAbi,
    vaultFactoryAbi,
    vaultAccountAbi,
    vaultAccountFactoryAbi,
    feeRouterAbi,
    vaultProfileRegistryAbi,
    vaultProfilesAbi,
  ].flatMap((abi) => (abi as Abi).filter((item) => item.type === 'error')),
] as Abi;

/** Each known error's name by its selector, for revert data too short to decode. */
const selectorNames = new Map<string, string>(
  knownErrors.flatMap((item) => (item.type === 'error' ? [[toFunctionSelector(formatAbiItem(item)), item.name]] : [])),
);

export type Revert = { name: string; args: readonly unknown[] };

const isHex = (value: unknown): value is Hex => typeof value === 'string' && /^0x[0-9a-fA-F]{8,}$/.test(value);

/**
 * The custom error a transaction or its gas estimate reverted with, decoded against every error the site's contracts
 * (and USDC) can raise. Null when there is none, e.g. a revert string (its shortMessage already reads well) or a wallet
 * rejection. A selector no ABI knows comes back as its hex name.
 */
export function decodeRevert(cause: unknown): Revert | null {
  if (!(cause instanceof BaseError)) return null;
  // The first revert data along the error chain: viem's `raw`, an RPC error's `data`, or a wallet's `data.data`.
  let data: Hex | undefined;
  cause.walk((error) => {
    const e = error as { data?: unknown; raw?: unknown };
    for (const candidate of [e.raw, e.data, (e.data as { data?: unknown } | undefined)?.data]) {
      if (isHex(candidate)) {
        data = candidate;
        return true;
      }
    }
    return false;
  });
  // Wallets often flatten the revert into text: "execution reverted: custom error 0xe450d38c: 000…".
  if (!data) {
    const match = /custom error (0x[0-9a-fA-F]{8})(?::?\s*(?:0x)?([0-9a-fA-F]*))?/.exec(
      `${cause.message} ${cause.details ?? ''}`,
    );
    if (match) data = `${match[1]}${match[2] ?? ''}` as Hex;
  }
  if (!data) return null;
  // Error(string) and Panic(uint256) are not custom errors: the reason text is shown as is.
  if (data.startsWith('0x08c379a0') || data.startsWith('0x4e487b71')) return null;
  try {
    const decoded = decodeErrorResult({ abi: knownErrors, data });
    return { name: decoded.errorName, args: decoded.args ?? [] };
  } catch {
    const selector = data.slice(0, 10).toLowerCase();
    return { name: selectorNames.get(selector) ?? selector, args: [] };
  }
}

/**
 * Seconds to wait when a call reverted `NotReady(untilBlock)`: an earlier deposit's USDC is still reaching HyperCore
 * (OpenVaultBase._settleInFlight, at most coreCreditBlocks or IN_FLIGHT_FLOOR_BLOCKS from its send), or a closing-cost
 * measurement runs. One small block a second (knowledge W9); at least one. Null for any other revert, or when the
 * error carries no block (a wallet that kept only the selector).
 */
export function notReadyWait(revert: Revert | null, currentBlock: bigint): number | null {
  if (revert?.name !== 'NotReady') return null;
  const until = revert.args[0];
  if (typeof until !== 'bigint') return null;
  return Math.max(1, Number(until - currentBlock));
}
