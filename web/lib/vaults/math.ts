import { sharedConstants as C, vaultConstants as V } from '@/lib/contracts/generated/constants';
import { PRICE_SCALE, sharesValue } from '@/lib/math/units';

/**
 * The site's mirror of the contracts' VaultMath library (contracts/src/libraries/VaultMath.sol): one bigint function
 * per Solidity function, same name, same argument order, same floor division (`Math.mulDiv`; rounded up where the
 * Solidity says so). lib/vaults/math.vectors.test.ts checks every one against the golden vectors the contracts write
 * (lib/contracts/generated/vault-math-vectors.json), and lib/vaults/payment.vectors.test.ts the queue's payments
 * (`payment`) against what a vault on the simulator paid (contracts/vectors/vault-payments.json). The helpers the
 * pages use (deposit and withdrawal quotes, the caps) are built on them, and every constant comes from the contract
 * sources (lib/contracts/generated/constants.ts), so a rule changed in Solidity cannot be left behind on the site.
 * Units: USDC and USD amounts 6 decimals; shares 18 decimals; prices USDC per share with 18 decimals (PRICE_SCALE);
 * `*Bps` basis points, `*Ppm` millionths.
 */
export const BPS = V.BPS;
/** Millionths: the platform entry fee's unit (1 = 0.0001%). */
export const PPM = V.PPM;
export { PRICE_SCALE, sharesValue };
/** Durations in seconds. The taker fee and the minimum deposit or withdrawal are platform tunables
 *  (VaultFactory.tunables, lib/hooks/usePlatformTunables). */
export const WITHDRAWAL_GRACE_S = Number(V.WITHDRAWAL_GRACE);
export const EMERGENCY_STEP_S = Number(V.EMERGENCY_STEP_DELAY);
/** Holders a `distribute` call pays: about 1.1M gas measured for 25 with a mock USDC, well inside a 3M small block
 *  (knowledge W9), leaving room for the real USDC contract's heavier transfer. */
export const DISTRIBUTE_BATCH = 25n;
/** Least idle USDC (6 decimals) that starts another distribution round after the first (OpenVault DUST_USD). */
export const MIN_ROUND_USDC = V.DUST_USD;

export { HL_MAKER_FEE_PCT, HL_SPOT_TAKER_FEE_PCT, HL_TAKER_FEE_PCT, MIN_USEFUL_DEPOSIT } from '@/lib/config/constants';

const min = (a: bigint, b: bigint) => (a < b ? a : b);
const max = (a: bigint, b: bigint) => (a > b ? a : b);
/** OpenZeppelin `Math.mulDiv`: a × b / c rounded down (bigint, so no overflow). */
const mulDiv = (a: bigint, b: bigint, c: bigint) => (a * b) / c;
/** `Math.mulDiv(…, Rounding.Ceil)`. */
const mulDivCeil = (a: bigint, b: bigint, c: bigint) => {
  const p = a * b;
  return p / c + (p % c === 0n ? 0n : 1n);
};
const ceilDiv = (a: bigint, b: bigint) => a / b + (a % b === 0n ? 0n : 1n);

/*//////////////////////////////////////////////////////////////
                    One asset function, one price
//////////////////////////////////////////////////////////////*/

/** What the one asset function reads (VaultMath.Assets): E, R, T, C (signed), U, G⁺, G⁻ and the share supply (the
 *  shares in the withdrawal queue are in it: they own their part of the account until paid). */
export type Assets = {
  evm: bigint;
  reserved: bigint;
  transit: bigint;
  core: bigint;
  unsellable: bigint;
  gapUp: bigint;
  gapDown: bigint;
  supply: bigint;
};

/** A = E − R + T + C: what the shares are worth at the mark (signed). */
export function assets(a: Assets): bigint {
  return a.evm - a.reserved + a.transit + a.core;
}

/** A − G⁻ − U: what a leaver's shares are worth; 0 when nothing is left at that side. */
export function exitValue(a: Assets): bigint {
  const v = assets(a) - a.gapDown - a.unsellable;
  return v > 0n ? v : 0n;
}

/** A + G⁺: what an entrant pays for; 0 when `exitValue` is 0. */
export function entryValue(a: Assets): bigint {
  return exitValue(a) === 0n ? 0n : assets(a) + a.gapUp;
}

/** USDC per share (18 decimals) of `value` over `supply`. */
export function price(value: bigint, supply: bigint): bigint {
  return mulDiv(value, PRICE_SCALE, supply);
}

/** Shares (18 decimals) that `value` buys at `price_`. */
export function sharesAt(value: bigint, price_: bigint): bigint {
  return mulDiv(value, PRICE_SCALE, price_);
}

/** What `shares` are worth at `price_` (USDC, 6 decimals): lib/math/units `sharesValue`, the indexer's too. */
export const valueOf: (shares: bigint, price_: bigint) => bigint = sharesValue;

/*//////////////////////////////////////////////////////////////
                             Deposits
//////////////////////////////////////////////////////////////*/

/** A deposit of `x` USDC into a vault worth `entryAssets` (A + G⁺) with `supply` shares: the platform's fee
 *  (`platformPpm` of `x`), the leader's entry fee (`entryBps` of the rest, kept in the vault for those already in,
 *  so the shares are priced as if it were there), the shares minted, `(net − entryFee) · S / (entryAssets +
 *  entryFee)`, and the entry price shown. */
export function mint(
  x: bigint,
  platformPpm: bigint,
  entryBps: bigint,
  entryAssets: bigint,
  supply: bigint,
): readonly [platformFee: bigint, entryFee: bigint, shares: bigint, price: bigint] {
  const price_ = price(entryAssets, supply);
  const platformFee = (x * platformPpm) / PPM;
  const net = x - platformFee;
  const entryFee = (net * entryBps) / BPS;
  const shares = mulDiv(net - entryFee, supply, entryAssets + entryFee);
  return [platformFee, entryFee, shares, price_];
}

/** A holder's average entry price after buying `shares` at `paid` per share, holding `held` bought at `entry`. */
export function blendedEntry(held: bigint, entry: bigint, shares: bigint, paid: bigint): bigint {
  return mulDiv(held, entry, held + shares) + mulDiv(shares, paid, held + shares);
}

/*//////////////////////////////////////////////////////////////
                            Withdrawals
//////////////////////////////////////////////////////////////*/

/** Shares of a withdrawal of `shares` at exit price `pOut` that go to the leader and the platform: `feeBps` of the
 *  holder's gain above their `entry` price; none for the leader and the platform (`exempt`), none without a gain. */
export function perfFeeShares(shares: bigint, entry: bigint, pOut: bigint, feeBps: bigint, exempt: boolean): bigint {
  if (exempt || feeBps === 0n || pOut <= entry) return 0n;
  return mulDiv(shares, (pOut - entry) * feeBps, pOut * BPS);
}

/** The split of a fee `fee`: the platform's part (`platformBps` of it), of which the payer's referrer gets `shareBps`
 *  (nothing without a referrer) and the platform the rest; the leader gets what is left. */
export function referralSplit(
  fee: bigint,
  platformBps: bigint,
  shareBps: bigint,
  hasReferrer: boolean,
): readonly [toReferrer: bigint, toPlatform: bigint, toLeader: bigint] {
  const platform = (fee * platformBps) / BPS;
  const toReferrer = hasReferrer ? (platform * shareBps) / BPS : 0n;
  return [toReferrer, platform - toReferrer, fee - platform];
}

/** The platform's close fee on a payment of `shares` out of `supply` (VaultMath.closeFee): `closeFeeBps` of their part
 *  of `notional`, the vault's positions and tracked balances at the payment (USDC), at most `payout`. Nothing with no
 *  positions. */
export function closeFee(
  notional: bigint,
  closeFeeBps: bigint,
  shares: bigint,
  supply: bigint,
  payout: bigint,
): bigint {
  if (notional === 0n || closeFeeBps === 0n || supply === 0n) return 0n;
  const fee = mulDiv((notional * closeFeeBps) / BPS, shares, supply);
  return fee < payout ? fee : payout;
}

/** The round fee a payment of `shares` out of `supply` pays the vault once a closing round went out for it
 *  (VaultMath.roundFee): `takerBps` of their part of `notional`, times the stayers' part of the supply (the shares
 *  not in the queue, `supply - locked`), at most `payout`. It stays with the holders. */
export function roundFee(
  notional: bigint,
  takerBps: bigint,
  shares: bigint,
  supply: bigint,
  locked: bigint,
  payout: bigint,
): bigint {
  if (notional === 0n || takerBps === 0n || supply === 0n || locked >= supply) return 0n;
  const slice = mulDiv((notional * takerBps) / BPS, shares, supply);
  const fee = mulDiv(slice, supply - locked, supply);
  return fee < payout ? fee : payout;
}

/** Shares a payment of `cash` USDC covers at unit price `unit` (0 when `unit` is 0): all `unpaid` when they are worth
 *  no more than the cash, else as many as the cash buys, rounded down (VaultMath.payableShares). */
export function payableShares(unpaid: bigint, cash: bigint, unit: bigint): bigint {
  if (unit === 0n) return 0n;
  if (valueOf(unpaid, unit) <= cash) return unpaid;
  return mulDiv(cash, PRICE_SCALE, unit);
}

/** One, as the fraction of every position a closing round closes (Constants.FRACTION_ONE). */
export const FRACTION_ONE = C.FRACTION_ONE;

/** The fraction (FRACTION_ONE = all) of every position and balance a closing round closes: what the queue is short,
 *  `shortfall` (USDC owed beyond the free USDC on HyperEVM and HyperCore), over `locked`, what closing everything
 *  would free (the HyperCore account's value less its free USDC), at most all of it. */
export function roundFraction(shortfall: bigint, locked: bigint): bigint {
  return min(mulDiv(shortfall, FRACTION_ONE, locked), FRACTION_ONE);
}

/** `num / den` of a position of `size`, and its notional (part × px / unit). A slice below the exchange minimum is
 *  dropped, or with `grow` grown to it (at most the whole position). */
export function slice(
  size: bigint,
  num: bigint,
  den: bigint,
  px: bigint,
  unit: bigint,
  grow: boolean,
): readonly [part: bigint, notional: bigint] {
  let part = min(mulDiv(size, num, den), size);
  let notional = mulDiv(part, px, unit);
  if (notional >= C.MIN_ORDER_USD) return [part, notional];
  if (!grow) return [0n, 0n];
  part = min(mulDivCeil(C.MIN_ORDER_USD, unit, px), size);
  notional = mulDiv(part, px, unit);
  return [part, notional];
}

/*//////////////////////////////////////////////////////////////
                              Trading
//////////////////////////////////////////////////////////////*/

/** The platform's trading fee on a market order of `notional` (at most `cap`): `rateBps` of it times the leader's
 *  share of the vault, as `fee` USDC; the leader's `shares` worth it at the exit price (rounded up; 0 while the vault
 *  is worth nothing at that side); the leader's `free` shares above the vault's minimum share; and that price. */
export function tradeFee(
  notional: bigint,
  cap: bigint,
  rateBps: bigint,
  leaderShares: bigint,
  supply: bigint,
  exitAssets: bigint,
  minShareBps: bigint,
): readonly [fee: bigint, shares: bigint, free: bigint, price: bigint] {
  const fee = mulDiv(min(notional, cap) * rateBps, leaderShares, BPS * supply);
  let shares = 0n;
  let price_ = 0n;
  if (exitAssets !== 0n) {
    shares = mulDivCeil(fee, supply, exitAssets);
    price_ = price(exitAssets, supply);
  }
  const floor = ceilDiv(supply * minShareBps, BPS);
  const free = minShareBps === 0n ? leaderShares : leaderShares > floor ? leaderShares - floor : 0n;
  return [fee, shares, free, price_];
}

/** The order cap: `maxNotionalBps` of the vault's assets `nav` (0 when it is worth nothing). */
export function orderCap(nav: bigint, maxNotionalBps: bigint): bigint {
  return nav > 0n ? (nav * maxNotionalBps) / BPS : 0n;
}

/** Perp exposure an opening order of `notional` would bring the vault to: the `positions` now, the opening IOCs of
 *  the credit window (`recentOpen`) the positions have not grown by yet (from `recentOpenBase`), every resting
 *  opening order (`restingOpen`) and the order itself. */
export function exposure(
  positions: bigint,
  recentOpen: bigint,
  recentOpenBase: bigint,
  restingOpen: bigint,
  notional: bigint,
): bigint {
  const landed = positions > recentOpenBase ? positions - recentOpenBase : 0n;
  return positions + (recentOpen > landed ? recentOpen - landed : 0n) + restingOpen + notional;
}

/** What a deposit sends to HyperCore of `idle` USDC: all but `bufferBps` of the vault's assets `nav`. */
export function deployable(idle: bigint, nav: bigint, bufferBps: bigint): bigint {
  const keep = nav > 0n ? (nav * bufferBps) / BPS : 0n;
  return idle > keep ? idle - keep : 0n;
}

/*//////////////////////////////////////////////////////////////
                      Distribution after a stop
//////////////////////////////////////////////////////////////*/

/** A distribution round of `idle` USDC over `supply` shares: what it adds to `paidPerShare` (18 decimals) and the
 *  USDC it sets aside for the holders. */
export function distributionRound(idle: bigint, supply: bigint): readonly [addPerShare: bigint, setAside: bigint] {
  const addPerShare = price(idle, supply);
  return [addPerShare, valueOf(supply, addPerShare)];
}

/** A holder's payout for the rounds since `lastPaid` up to `paidPerShare`, on `shares`: `gross`, and the performance
 *  fee on it, `feeBps` of what the payout per share has gone past their `entry` price in these rounds (none when
 *  `exempt`), never above `gross`. */
export function distributionPayout(
  shares: bigint,
  paidPerShare: bigint,
  lastPaid: bigint,
  entry: bigint,
  feeBps: bigint,
  exempt: boolean,
): readonly [gross: bigint, fee: bigint] {
  const gross = valueOf(shares, paidPerShare - lastPaid);
  const from = max(lastPaid, entry);
  if (exempt || feeBps === 0n || paidPerShare <= from) return [gross, 0n];
  return [gross, min(mulDiv(shares, (paidPerShare - from) * feeBps, PRICE_SCALE * BPS), gross)];
}

/*//////////////////////////////////////////////////////////////
                         Drawdown, emergency
//////////////////////////////////////////////////////////////*/

/** Whether price `p` is below the daily `checkpoint` by `limitBps`, or below the highest checkpoint `peak` by twice
 *  the limit (at most DRAWDOWN_PEAK_CAP_BPS). Never when the limit is 100% (the stop is off). */
export function belowDrawdown(p: bigint, checkpoint: bigint, peak: bigint, limitBps: bigint): boolean {
  if (limitBps >= BPS) return false;
  return (
    p * BPS < checkpoint * (BPS - limitBps) || p * BPS < peak * (BPS - min(2n * limitBps, V.DRAWDOWN_PEAK_CAP_BPS))
  );
}

/** Price band of an emergency closing step `elapsed` seconds after the stop: narrow at first, wider by
 *  EMERGENCY_BAND_PER_HOUR_BPS an hour up to EMERGENCY_PRICE_BAND_BPS. */
export function emergencyBand(elapsed: bigint): bigint {
  return min(
    V.EMERGENCY_BAND_START_BPS + (elapsed * V.EMERGENCY_BAND_PER_HOUR_BPS) / 3600n,
    V.EMERGENCY_PRICE_BAND_BPS,
  );
}

/*//////////////////////////////////////////////////////////////
                       What the pages use
//////////////////////////////////////////////////////////////*/

/** Shares a deposit gets, as OpenVault (`mint`): the platform fee comes off first, then the entry fee, and the shares
 *  are priced as if the entry fee were already in the vault. `price` is the deposit side of quotePrices and `supply`
 *  the share supply; the vault's entry value is read back from them (`valueOf(supply, price)`, at most a unit of USDC
 *  under the contract's, so the shares shown are the contract's or a hair more). */
export function depositQuote(input: {
  assets: bigint;
  price: bigint;
  supply: bigint;
  entryFeeBps: number;
  platformEntryFeePpm: number;
}) {
  const ppm = BigInt(input.platformEntryFeePpm);
  const bps = BigInt(input.entryFeeBps);
  if (input.price <= 0n || input.supply <= 0n) {
    const platformFee = (input.assets * ppm) / PPM;
    const entryFee = ((input.assets - platformFee) * bps) / BPS;
    return { platformFee, entryFee, shares: 0n };
  }
  const [platformFee, entryFee, shares] = mint(
    input.assets,
    ppm,
    bps,
    valueOf(input.supply, input.price),
    input.supply,
  );
  return { platformFee, entryFee, shares };
}

/** Whether the drawdown stop is off: a limit of 100% (`belowDrawdown` never fires). */
export const drawdownStopOff = (maxDrawdownBps: number) => maxDrawdownBps >= Number(BPS);

/** Whether the vault is past its drawdown limit (`belowDrawdown`), as `triggerEmergency` sees it: `price` is the entry
 *  side (quotePrices' deposit price, held perps at the side of mark and oracle worth more), against the daily
 *  checkpoint, or twice the limit (at most 90%) from the peak, both taken at the exit side. Never when the stop is
 *  off. */
export function pastDrawdownLimit(input: {
  price: bigint;
  checkpointPrice: bigint;
  peakPrice: bigint;
  maxDrawdownBps: number;
}): boolean {
  return belowDrawdown(input.price, input.checkpointPrice, input.peakPrice, BigInt(input.maxDrawdownBps));
}

/** The emergency close's price band `secondsStopped` after the stop, in bps (`emergencyBand`). */
export function emergencyBandBps(secondsStopped: number): number {
  return Number(emergencyBand(BigInt(Math.max(0, Math.floor(secondsStopped)))));
}

/**
 * One payment of the withdrawal queue, as OpenVaultBase._payRecord and _paymentFees make it: of a record with
 * `unpaid` shares, the shares `cash` (USDC on HyperEVM free for the queue) covers at the call's exit price `pOut`
 * (`payableShares`); the performance fee's shares on them, the owner's gain above their `entryPrice` (none for the
 * leader and the platform, `exempt`), moved to the leader; the rest's worth at `pOut` (`gross`), less the platform's
 * close fee on the paid shares' part of `notional` (the positions and tracked balances the call read) and, once a
 * closing round went out in the request's block or later (`roundOut`: `lastRoundBlock >= requestedBlock`), the round
 * fee (`roundFee`, over `locked`, the shares in the queue before the payment), which stays in the vault. `supply` is
 * the share supply at the payment. Nothing is paid when the cash covers no share, nor a part whose fees take all of
 * it (the record waits).
 */
export function payment(input: {
  unpaid: bigint;
  cash: bigint;
  pOut: bigint;
  entryPrice: bigint;
  exempt: boolean;
  performanceFeeBps: bigint;
  closeFeeBps: bigint;
  takerFeeBps: bigint;
  notional: bigint;
  supply: bigint;
  locked: bigint;
  roundOut: boolean;
}) {
  const none = { shares: 0n, feeShares: 0n, gross: 0n, closeFee: 0n, roundFee: 0n, assets: 0n };
  const shares = payableShares(input.unpaid, input.cash, input.pOut);
  if (shares === 0n) return none;
  const feeShares = perfFeeShares(shares, input.entryPrice, input.pOut, input.performanceFeeBps, input.exempt);
  const gross = valueOf(shares - feeShares, input.pOut);
  const close = closeFee(input.notional, input.closeFeeBps, shares, input.supply, gross);
  const round = input.roundOut
    ? roundFee(input.notional, input.takerFeeBps, shares, input.supply, input.locked, gross - close)
    : 0n;
  const assets = gross - close - round;
  if (assets === 0n && shares !== input.unpaid) return none;
  return { shares, feeShares, gross, closeFee: close, roundFee: round, assets };
}

/**
 * What a withdrawal of `shares` would be paid now, whole (`payment` with the cash for all of it): at the exit price
 * of the call (the leaver's side of quotePrices), the performance fee's shares (the gain above the entry price) moved
 * to the leader first, the platform's close fee off the payout and, when a closing round goes out for it
 * (`roundOut`, e.g. the simulated call sent one), the round fee over the queue with these shares in it (`locked`:
 * the shares in the queue now). Shares that wait are paid at the price of the moment they are paid, so this is an
 * estimate at today's price. Amounts in USDC (6 decimals); prices 18 decimals per share.
 */
export function withdrawQuote(input: {
  shares: bigint;
  price: bigint;
  /** The withdrawer's average entry price (OpenVault.entryPrice), and whether they are the leader. */
  entryPrice: bigint;
  isLeader: boolean;
  performanceFeeBps: number;
  closeFeeBps: number;
  supply: bigint;
  /** The vault's perp positions' notional and tracked tokens' value together (USDC, `closableNotional`). */
  notional: bigint;
  /** The platform's taker fee (VaultFactory.tunables), the shares in the queue now and whether a round goes out. */
  takerFeeBps?: number;
  locked?: bigint;
  roundOut?: boolean;
}) {
  const { price: pOut } = input;
  const paid = payment({
    unpaid: input.shares,
    cash: valueOf(input.shares, pOut),
    pOut,
    entryPrice: input.entryPrice,
    exempt: input.isLeader,
    performanceFeeBps: BigInt(input.performanceFeeBps),
    closeFeeBps: BigInt(input.closeFeeBps),
    takerFeeBps: BigInt(input.takerFeeBps ?? 0),
    notional: input.notional,
    supply: input.supply,
    locked: (input.locked ?? 0n) + input.shares,
    roundOut: input.roundOut ?? false,
  });
  return {
    price: pOut,
    gross: paid.gross,
    feeShares: paid.feeShares,
    performanceFee: valueOf(paid.feeShares, pOut),
    /** The platform's close fee on the shares' part of the positions, the round fee, and what is left. */
    closeFee: paid.closeFee,
    roundFee: paid.roundFee,
    assets: paid.assets,
  };
}

/**
 * Most shares the leader can withdraw now, as OpenVaultQueue.withdraw's `_requireLeaderShare(0)` after the request:
 * the leader keeps minShareBps of the shares outside the queue, (L − s)·BPS ≥ (S − s)·m  ⇒  s ≤ (L·BPS − S·m) /
 * (BPS − m), with L the leader's shares not in the queue (`balanceOf − locked`) and S the supply less every share in
 * it (`totalSupply − lockedShares`). Null when the rule does not apply (no minimum, or the vault is stopped).
 */
export function leaderWithdrawCap(input: {
  leaderShares: bigint;
  supply: bigint;
  minShareBps: number;
  stopped: boolean;
  /** The leader's shares in the queue (`locked(leader)`) and every share in it (`lockedShares`). */
  leaderLocked?: bigint;
  lockedShares?: bigint;
}): bigint | null {
  const m = BigInt(input.minShareBps);
  if (input.stopped || m === 0n) return null;
  const own = input.leaderShares - (input.leaderLocked ?? 0n);
  const room = own * BPS - (input.supply - (input.lockedShares ?? 0n)) * m;
  if (room <= 0n) return 0n;
  const cap = room / (BPS - m);
  return cap < own ? cap : own;
}

/**
 * Most USDC someone other than the leader can deposit now: the contract refuses a deposit whose shares would leave the
 * leader under minShareBps of the shares outside the queue (`_requireLeaderShare(minted)`), L·BPS ≥ (S + s)·m  ⇒
 * s ≤ L·BPS/m − S = room, with L the leader's shares not in the queue and S the supply less the shares in it, where
 * s are the shares it mints (`mint`): with k the part of the deposit left after both fees and f the entry fee's part,
 * s = k·x·S' / (A + f·x) over the whole supply S', so x ≤ room·A / (k·S' − room·f). Null when there is no limit (no
 * minimum, the depositor is the leader, or no deposit can reach the room).
 */
export function depositCap(input: {
  leaderShares: bigint;
  supply: bigint;
  minShareBps: number;
  price: bigint;
  entryFeeBps: number;
  platformEntryFeePpm: number;
  isLeader: boolean;
  /** The leader's shares in the queue (`locked(leader)`) and every share in it (`lockedShares`). */
  leaderLocked?: bigint;
  lockedShares?: bigint;
}): bigint | null {
  const m = BigInt(input.minShareBps);
  if (input.isLeader || m === 0n) return null;
  if (input.price === 0n) return 0n;
  const own = input.leaderShares - (input.leaderLocked ?? 0n);
  const room = (own * BPS) / m - (input.supply - (input.lockedShares ?? 0n));
  if (room <= 0n) return 0n;
  // k and f over the common denominator PPM·BPS.
  const afterPlatform = PPM - BigInt(input.platformEntryFeePpm);
  const keep = afterPlatform * (BPS - BigInt(input.entryFeeBps));
  const fee = afterPlatform * BigInt(input.entryFeeBps);
  const entryAssets = valueOf(input.supply, input.price);
  const denominator = keep * input.supply - room * fee;
  if (denominator <= 0n) return null;
  return (room * entryAssets * PPM * BPS) / denominator;
}
