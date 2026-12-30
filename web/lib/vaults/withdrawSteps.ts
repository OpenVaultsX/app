/**
 * The next call that moves a withdrawal on, worked out from the contract's own state (never from local memory), so a
 * closed tab resumes where the chain is. A withdrawal is finished in up to three kinds of calls, each one anybody may
 * send (OpenVault.withdraw, processWithdrawal), also once it is paid:
 *
 * 1. Its one closing round: an API vault closes the listed markets in the withdraw call itself, a Public (strict)
 *    vault its active markets, at most CLOSES_PER_CALL per call. When it holds more than that, the withdraw call sends
 *    none itself and processWithdrawal sends the round, a chunk per call (`openRound()` says how far it is; another
 *    withdrawal's round partly out goes first, whatever id the call names). `sentBlock` is set once it is out.
 * 2. Its resolution: `coreCreditBlocks` after `sentBlock` the orders have landed, and the next call reads what filled
 *    (`resolved`): the filled part is paid at the fixed price, the rest is cancelled and its shares go back to the
 *    owner, uncharged. A round that sent nothing resolves in the withdraw call.
 * 3. Its payment: paid in the call that finds HyperEVM holding the USDC for it and every withdrawal before it
 *    (cumAssets − cumPaid ≤ payout cash); otherwise the call asks HyperCore for the USDC, which lands a block or two
 *    later, and a later call pays.
 *
 * The page sends processWithdrawal for every step: it goes on with an unfinished round, resolves what has landed, pays
 * when it can, asks HyperCore for what is missing and never reverts for "nothing to do".
 */

/** What the page reads about one withdrawal. */
export type WithdrawalProgress = {
  id: bigint;
  paid: boolean;
  resolved: boolean;
  /** Unix seconds. */
  requestedAt: number;
  /** USDC owed to this and every earlier withdrawal (6 decimals). */
  cumAssets: bigint;
  /** It has a closing round, and the block its closes went out in full (0: not yet, or none). */
  closes: boolean;
  sentBlock: bigint;
};

export type WithdrawStep =
  | { kind: 'done' }
  /** Send processWithdrawal now. `key` names this exact call, so the page asks the wallet for it once. */
  | { kind: 'send'; reason: 'close' | 'resolve' | 'pay' | 'ask'; key: string }
  /** Nothing useful to send before `until` (unix seconds): the last orders or the USDC are on their way. */
  | { kind: 'wait'; reason: 'landing' | 'credit'; until: number };

/** Seconds the page leaves between two calls for the same withdrawal: HyperEVM makes a small block about every
 *  second and HyperCore credits USDC a few blocks later (knowledge W5), so an earlier call would find nothing new. */
export const STEP_GAP_S = 3;
/** Seconds the page gives the USDC asked from HyperCore to land before the next call asks again (the contract asks
 *  at most once per FUNDS_REQUEST_DELAY, 10 s). */
export const ASK_AGAIN_S = 15;

export function nextWithdrawStep(input: {
  withdrawal: WithdrawalProgress;
  /** Chain time, unix seconds (useNow), and the latest block number. */
  now: number;
  block: bigint;
  /** USDC on HyperEVM that can pay withdrawals (payoutCash) and the vault's cumPaid. */
  cash: bigint;
  cumPaid: bigint;
  /** When the page last sent a call for this withdrawal (0: never, e.g. after a reload). */
  lastSent: number;
  /** VaultFactory.tunables().coreCreditBlocks: the orders have landed this many blocks after `sentBlock`; about as
   *  many seconds at one small block a second (knowledge W9). */
  creditBlocks: number;
}): WithdrawStep {
  const { withdrawal: w, now } = input;
  if (w.paid) return { kind: 'done' };
  // The withdraw call itself counts as the first call: it sent what fit and asked HyperCore for the rest.
  const last = Math.max(input.lastSent, w.requestedAt);
  const gapEnd = last + STEP_GAP_S;
  if (!w.resolved) {
    // The round goes out a chunk per call (a public vault past CLOSES_PER_CALL markets).
    if (w.closes && w.sentBlock === 0n) {
      if (now < gapEnd) return { kind: 'wait', reason: 'landing', until: gapEnd };
      return { kind: 'send', reason: 'close', key: `${w.id}:close:${last}` };
    }
    // Out: the orders land within the credit window, then the next call reads what filled.
    const readyBlock = w.sentBlock + BigInt(input.creditBlocks) + 1n;
    if (input.block < readyBlock) {
      const until = Math.max(gapEnd, now + Number(readyBlock - input.block));
      return { kind: 'wait', reason: 'credit', until };
    }
    if (now < gapEnd) return { kind: 'wait', reason: 'landing', until: gapEnd };
    return { kind: 'send', reason: 'resolve', key: `${w.id}:resolve:${last}` };
  }
  if (input.cash >= w.cumAssets - input.cumPaid) {
    if (now < gapEnd) return { kind: 'wait', reason: 'landing', until: gapEnd };
    return { kind: 'send', reason: 'pay', key: `${w.id}:pay:${input.cash}` };
  }
  // USDC still missing: it was asked from HyperCore and lands a block or two later. If it has not after a while, the
  // next call asks again.
  const askAt = last + ASK_AGAIN_S;
  if (now < askAt) return { kind: 'wait', reason: 'landing', until: askAt };
  return { kind: 'send', reason: 'ask', key: `${w.id}:ask:${askAt}` };
}

/** Closes still to send in the round and the calls they take, from the markets the vault holds now. */
export function roundCalls(input: { assets: number; sent: number; perCall: number }) {
  const left = Math.max(0, input.assets - input.sent);
  return { left, calls: Math.ceil(left / Math.max(1, input.perCall)) };
}

/**
 * How a resolved withdrawal ended, from the record (OpenVault.withdrawal) and, when the page saw it, the
 * `WithdrawalResolved` event's `filledBps`:
 * - `filled`: its closes filled in full (or none were needed), it is paid in full;
 * - `partial`: part of its closes filled within the band; that part is paid, the rest of the shares came back;
 * - `cancelled`: nothing filled within the band (or the vault stopped first): every share came back, nothing charged.
 * Null while it is not resolved.
 */
export function resolutionOf(
  w: Pick<WithdrawalProgress, 'resolved'> & { assets: bigint },
  filledBps: number | undefined,
): 'filled' | 'partial' | 'cancelled' | null {
  if (!w.resolved) return null;
  if (w.assets === 0n) return 'cancelled';
  return filledBps !== undefined && filledBps < 10_000 ? 'partial' : 'filled';
}

/** The band to offer for another try after a cancelled withdrawal: twice the one that did not fill, at most `max`
 *  (MAX_WITHDRAW_SLIPPAGE_BPS); null when it was already at the widest. */
export function widerBand(bandBps: number, maxBps: number): number | null {
  if (bandBps >= maxBps) return null;
  return Math.min(bandBps * 2, maxBps);
}
