import { BaseError } from 'viem';

/**
 * Whether a wallet takes several calls in one confirmation (EIP-5792 `wallet_getCapabilities` / `wallet_sendCalls`) on
 * this chain, and how:
 *   atomic  `atomic.status` is `supported`: the calls may go as one transaction, all or nothing. Bundles are packed to
 *           fit a small block together (lib/create/draftPlan `packCalls`), and the start may go with the last listing.
 *   calls   the wallet takes bundles for this chain but not atomically: it sends each call as a transaction of its own
 *           after one confirmation. The start never goes in such a bundle: a listing that fails would not stop it.
 *   none    no EIP-5792 for this chain, `ready` (the wallet would first ask to turn the account into a smart account,
 *           which the leader did not ask for), or no answer: one transaction per step.
 * Never relied on: a bundle refused as unsupported falls back to one transaction per step.
 */
export type Bundling = 'atomic' | 'calls' | 'none';

/** From `getCapabilities(config, { chainId })`: undefined when the wallet lists nothing for the chain. */
export function bundlingOf(capabilities: unknown): Bundling {
  if (!capabilities || typeof capabilities !== 'object') return 'none';
  const atomic = (capabilities as { atomic?: { status?: unknown } }).atomic;
  if (atomic?.status === 'supported') return 'atomic';
  if (atomic?.status === 'ready') return 'none';
  return 'calls';
}

/** EIP-1193 4200 (method not supported), JSON-RPC -32601 (method not found) and EIP-5792's 5700 (capability), 5710
 *  (chain), 5740 (bundle too large), 5750 (upgrade refused) and 5760 (atomicity not supported). */
const UNSUPPORTED = new Set([4200, -32601, 5700, 5710, 5740, 5750, 5760]);

/** The wallet refused the bundle as such, not the leader: the steps go one by one instead. */
export const isBundleUnsupported = (cause: unknown): boolean =>
  cause instanceof BaseError &&
  Boolean(cause.walk((e) => UNSUPPORTED.has((e as { code?: number }).code ?? 0))) &&
  !isRefused(cause);

/** EIP-1193 4001: the leader declined in the wallet. */
export const isRefused = (cause: unknown): boolean =>
  (cause instanceof BaseError && Boolean(cause.walk((e) => (e as { code?: number }).code === 4001))) ||
  /reject|denied|cancel/i.test(cause instanceof Error ? cause.message : '');
