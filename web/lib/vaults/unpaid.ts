/**
 * What an unpaid withdrawal waits for, from what the site already reads, and the two-call finish for the gas case.
 * A withdrawal's amount is fixed at request (OpenVaultQueue._record; paid at most that, less what a fall of the share
 * price since takes off, VaultMath.payout) and paid in order from the vault's free USDC on
 * HyperEVM; what is missing is asked from HyperCore and lands a block later. That transfer is paid in HYPE from the
 * vault's HyperCore spot balance (knowledge W10): with none, HyperCore takes the fee in USDC, and a request for the
 * whole free USDC, the usual one when the queue is short, has nothing left for it and does not go through. Then the
 * withdrawal stays unpaid until someone sends HYPE (`fundCoreGas`, anyone) and calls `processWithdrawal` again.
 */
import type { GasState } from './leader';

/**
 * - `paid`: the USDC is in the owner's wallet (or held for it: `unclaimed`);
 * - `covered`: HyperEVM holds the USDC for it and every withdrawal before it, so the next call pays it;
 * - `gas`: the vault's HyperCore account cannot pay the transfer back (no HYPE for even one, W10);
 * - `transit`: the USDC was asked from HyperCore and lands a block later; any later call pays.
 */
export type PayState = 'paid' | 'covered' | 'gas' | 'transit';

export function payState(input: {
  paid: boolean;
  /** USDC owed to this and every earlier withdrawal, and what the vault paid so far (6 decimals). */
  cumAssets: bigint;
  cumPaid: bigint;
  /** USDC on HyperEVM that can pay withdrawals (quotes.payoutCash). */
  cash: bigint;
  gas: GasState;
}): PayState {
  if (input.paid) return 'paid';
  if (input.cash >= input.cumAssets - input.cumPaid) return 'covered';
  // Unknown gas (not read yet, or the devnet's simulator, which keeps none) is not a shortage.
  if (input.gas.transfers !== null && input.gas.transfers < 1) return 'gas';
  return 'transit';
}

/** Whether the connected wallet can send the top-up: its HYPE on HyperEVM covers it (null until read). */
export function walletCoversTopUp(walletHype: bigint | undefined, topUp: bigint): boolean | null {
  if (walletHype === undefined) return null;
  return walletHype > topUp;
}

export type GasFinish = 'stopped' | 'funded' | 'done';

/**
 * Adds HYPE to the vault's HyperCore gas, then, once that transaction is confirmed, processes withdrawal `id`
 * (oldest unpaid of the caller: payments go in order). Each call resolves to its receipt, or null when it failed or
 * the wallet refused it (useTx.run); nothing is sent after a failed top-up, and a failed process leaves the HYPE
 * in place for the next press.
 */
export async function addGasAndFinish(
  calls: {
    fundCoreGas: (value: bigint) => Promise<unknown | null>;
    processWithdrawal: (id: bigint, markets: readonly number[]) => Promise<unknown | null>;
  },
  input: { id: bigint; topUp: bigint; markets: readonly number[] },
): Promise<GasFinish> {
  const funded = await calls.fundCoreGas(input.topUp);
  if (!funded) return 'stopped';
  const processed = await calls.processWithdrawal(input.id, input.markets);
  return processed ? 'done' : 'funded';
}
