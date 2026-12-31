/**
 * The next call that moves a withdrawal on, worked out from the contract's own state (never from local memory), so a
 * closed tab resumes where the chain is. A withdrawal is a fixed claim (OpenVault.withdraw burns the shares and fixes
 * the USDC owed); it is paid in request order by any call that finds HyperEVM holding the USDC for it and every
 * withdrawal before it (cumAssets − cumPaid ≤ payout cash). While the vault is short, processWithdrawal sends a closing
 * round (reduce-only orders for the fraction of every position the shortfall is of what closing everything would free;
 * a public vault at most CLOSES_PER_CALL per call, the next call goes on with the rest), asks HyperCore for the USDC
 * (which lands a block or two later) and pays what it can. Rounds go out at most once per credit window
 * (`lastRoundBlock` + coreCreditBlocks): the last one's orders are landing meanwhile.
 *
 * The page sends processWithdrawal for every step: it goes on with a round partly out, sends the next round when one
 * is due, pays when it can, asks HyperCore for what is missing and never reverts for "nothing to do".
 */

/** What the page reads about one withdrawal. */
export type WithdrawalProgress = {
  id: bigint;
  paid: boolean;
  /** Unix seconds. */
  requestedAt: number;
  /** USDC owed to this and every earlier withdrawal (6 decimals). */
  cumAssets: bigint;
};

export type WithdrawStep =
  | { kind: 'done' }
  /** Send processWithdrawal now. `key` names this exact call, so the page asks the wallet for it once. `pay`: the USDC
   *  is on HyperEVM; `process`: a round partly out goes on, or a new round and the request for the USDC. */
  | { kind: 'send'; reason: 'pay' | 'process'; key: string }
  /** Nothing useful to send before `until` (unix seconds): the last round's orders or the USDC are on their way. */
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
  /** VaultFactory.tunables().coreCreditBlocks: a round's orders have landed this many blocks after it went out;
   *  about as many seconds at one small block a second (knowledge W9). */
  creditBlocks: number;
  /** OpenVault.lastRoundBlock (the last closing round out in full) and whether a public vault's round is partly out
   *  (openRound). */
  lastRoundBlock: bigint;
  roundOpen: boolean;
}): WithdrawStep {
  const { withdrawal: w, now } = input;
  if (w.paid) return { kind: 'done' };
  // The withdraw call itself counts as the first call: it sent what fit and asked HyperCore for the rest.
  const last = Math.max(input.lastSent, w.requestedAt);
  const gapEnd = last + STEP_GAP_S;
  if (input.cash >= w.cumAssets - input.cumPaid) {
    if (now < gapEnd) return { kind: 'wait', reason: 'landing', until: gapEnd };
    return { kind: 'send', reason: 'pay', key: `${w.id}:pay:${input.cash}` };
  }
  // A round partly out goes on with the next call.
  if (input.roundOpen) {
    if (now < gapEnd) return { kind: 'wait', reason: 'landing', until: gapEnd };
    return { kind: 'send', reason: 'process', key: `${w.id}:chunk:${last}` };
  }
  // The last round's orders land within the credit window; the USDC asked for lands a block or two later.
  const readyBlock = input.lastRoundBlock + BigInt(input.creditBlocks) + 1n;
  if (input.lastRoundBlock !== 0n && input.block < readyBlock) {
    const until = Math.max(gapEnd, now + Number(readyBlock - input.block));
    return { kind: 'wait', reason: 'credit', until };
  }
  const askAt = last + ASK_AGAIN_S;
  if (now < askAt) return { kind: 'wait', reason: 'landing', until: askAt };
  return { kind: 'send', reason: 'process', key: `${w.id}:process:${askAt}` };
}

/** Closes still to send in the round and the calls they take, from the markets the vault holds now. */
export function roundCalls(input: { assets: number; sent: number; perCall: number }) {
  const left = Math.max(0, input.assets - input.sent);
  return { left, calls: Math.ceil(left / Math.max(1, input.perCall)) };
}
