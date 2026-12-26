/**
 * The next call that moves a withdrawal on, worked out from the contract's own state (never from local memory), so a
 * closed tab resumes where the chain is. A withdrawal is finished in up to four kinds of calls, each one anybody may
 * send (OpenVault.withdraw, processWithdrawal, closeFor), also once it is paid:
 *
 * 1. Its closing round: a Public (strict) vault sends at most CLOSES_PER_CALL closes per call. When the vault holds
 *    more active assets than that, the withdraw call sends none itself and processWithdrawal / closeFor send the
 *    round, a chunk per call. `closedInRound(id, …)[1]` tells whether the round has gone out in full.
 *    A strict round that holds back a closing cost is measured over all its calls, one withdrawal at a time
 *    (`measuring()`): it waits for a quiet account before its first chunk, and while another withdrawal's round holds
 *    the measurement, a call for this one sends that round's next chunk instead.
 * 2. Its closing cost: once the round is out, the next call measures what the closes cost (a block or a few later)
 *    and owes back the rest of the hold as a new withdrawal record (`closeCost(id)` until then).
 * 3. Its payment: paid in the call that finds HyperEVM holding the USDC for it and every withdrawal before it
 *    (cumAssets − cumPaid ≤ payout cash); otherwise a call asks HyperCore for the USDC, which lands a block or two
 *    later (never while a measurement runs).
 * 4. A new round when USDC is still missing `closeRetryDelay` after the last one (processWithdrawal does it, with no
 *    market list in a strict vault).
 *
 * The page sends processWithdrawal for every step: it goes on with an unfinished round, settles the closing cost,
 * pays when it can, asks HyperCore for what is missing and never reverts for "nothing to do" (closeFor does).
 */

/** `CloseCost.sentBlock` markers (OpenVaultQueue): no baseline yet, going out call by call, cannot be measured. */
export const PENDING = 2n ** 64n - 2n;
export const SENDING = 2n ** 64n - 3n;
export const UNMEASURED = 2n ** 64n - 1n;

/**
 * Where a strict withdrawal's closing cost stands (OpenVault.closeCost and measuring):
 * - `none`: nothing held back, or settled already;
 * - `queued`: its round waits while another withdrawal's round holds the measurement;
 * - `quiet`: it holds the measurement and waits for the account to be quiet before its first chunk;
 * - `sending`: its round is going out, measured over all its calls;
 * - `settling`: its round is out; the next call measures the cost and owes back the rest (refund pending);
 * - `unmeasured`: the window could not be measured; the next call keeps `keep` and owes back the rest.
 */
export type HoldState = 'none' | 'queued' | 'quiet' | 'sending' | 'settling' | 'unmeasured';

export function holdState(input: { id: bigint; held: bigint; sentBlock: bigint; measuring: bigint }): HoldState {
  if (input.held === 0n) return 'none';
  if (input.sentBlock === UNMEASURED) return 'unmeasured';
  if (input.sentBlock === SENDING) return 'sending';
  if (input.sentBlock === PENDING) {
    return input.measuring !== 0n && input.measuring !== input.id + 1n ? 'queued' : 'quiet';
  }
  return 'settling';
}

/** What the page reads about one withdrawal. */
export type WithdrawalProgress = {
  id: bigint;
  paid: boolean;
  /** Unix seconds. */
  requestedAt: number;
  /** Closing round (0: nothing to close) and when it started (0: not yet). */
  round: number;
  roundAt: number;
  /** USDC owed to this and every earlier withdrawal (6 decimals). */
  cumAssets: bigint;
  /** closedInRound(id, any)[1]: the current round has gone out in full. */
  roundSent: boolean;
  /** closeCost(id).held: USDC held back for its closes until measured (0: none, or settled). */
  held: bigint;
  hold: HoldState;
};

export type WithdrawStep =
  | { kind: 'done' }
  /** Send processWithdrawal now. `key` names this exact call, so the page asks the wallet for it once. */
  | { kind: 'send'; reason: 'close' | 'settle' | 'pay' | 'retry'; key: string }
  /** Nothing useful to send before `until` (unix seconds): the USDC or the last orders are on their way. */
  | { kind: 'wait'; reason: 'landing' | 'quiet' | 'retry'; until: number };

/** Seconds the page leaves between two calls for the same withdrawal: HyperEVM makes a small block about every
 *  second and HyperCore credits USDC a few blocks later (knowledge W5), so an earlier call would find nothing new. */
export const STEP_GAP_S = 3;

export function nextWithdrawStep(input: {
  withdrawal: WithdrawalProgress;
  /** Chain time, unix seconds (useNow). */
  now: number;
  /** USDC on HyperEVM that can pay withdrawals (payoutCash) and the vault's cumPaid. */
  cash: bigint;
  cumPaid: bigint;
  /** When the page last sent a call for this withdrawal (0: never, e.g. after a reload). */
  lastSent: number;
  /** VaultFactory.tunables().closeRetryDelay, seconds. */
  retryDelay: number;
  /** VaultFactory.tunables().coreCreditBlocks: about as many seconds at one small block a second (knowledge W9). */
  creditBlocks: number;
}): WithdrawStep {
  const { withdrawal: w, now } = input;
  if (w.paid && w.roundSent && w.held === 0n) return { kind: 'done' };
  // The withdraw call itself counts as the first call: it paid what it could and asked HyperCore for the rest.
  const last = Math.max(input.lastSent, w.requestedAt);
  const gapEnd = last + STEP_GAP_S;
  // A round that needs more calls goes on, paid or not: the withdrawal already paid for these closes.
  if (!w.roundSent) {
    // Waiting for a quiet account (its own round's baseline, or the round ahead holding the measurement): the
    // baseline needs the last order, close and funds request `coreCreditBlocks` old, so asking every few seconds
    // would only cost prompts.
    const quiet = w.hold === 'quiet' || w.hold === 'queued';
    const quietEnd = quiet ? last + Math.max(STEP_GAP_S, input.creditBlocks) : gapEnd;
    if (now < quietEnd) return { kind: 'wait', reason: quiet ? 'quiet' : 'landing', until: quietEnd };
    return { kind: 'send', reason: 'close', key: `${w.id}:close:${w.round}:${last}` };
  }
  // The round is out with a hold: the next call measures the cost and owes back the rest (paid in the same call).
  if (w.held > 0n) {
    if (now < gapEnd) return { kind: 'wait', reason: 'landing', until: gapEnd };
    return { kind: 'send', reason: 'settle', key: `${w.id}:settle:${last}` };
  }
  if (w.paid) return { kind: 'done' };
  if (input.cash >= w.cumAssets - input.cumPaid) {
    if (now < gapEnd) return { kind: 'wait', reason: 'landing', until: gapEnd };
    return { kind: 'send', reason: 'pay', key: `${w.id}:pay:${input.cash}` };
  }
  // USDC still missing: it is on its way from HyperCore. Once the last call (and the round's orders) had
  // `closeRetryDelay` to land, the next call asks again and closes what is still missing (a new round).
  const retryAt = Math.max(last, w.roundAt) + input.retryDelay;
  if (now < retryAt) return { kind: 'wait', reason: w.round > 0 ? 'retry' : 'landing', until: retryAt };
  return { kind: 'send', reason: 'retry', key: `${w.id}:retry:${retryAt}` };
}

/** Closes still to send in the current round and the calls they take, from the assets the vault holds now. */
export function roundCalls(input: { assets: number; sent: number; perCall: number }) {
  const left = Math.max(0, input.assets - input.sent);
  return { left, calls: Math.ceil(left / Math.max(1, input.perCall)) };
}
