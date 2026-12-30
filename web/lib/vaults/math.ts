import { sharedConstants as C, vaultConstants as V } from '@/lib/contracts/generated/constants';
import type { CorePositionView } from '@/lib/types/core';

/**
 * The site's mirror of the contracts' VaultMath library (contracts/src/libraries/VaultMath.sol): one bigint function
 * per Solidity function, same name, same argument order, same floor division (`Math.mulDiv`; rounded up where the
 * Solidity says so). lib/vaults/math.vectors.test.ts checks every one against the golden vectors the contracts write
 * (lib/contracts/generated/vault-math-vectors.json). The helpers the pages use (deposit and withdrawal quotes, the
 * caps, the drawdown test) are built on them, and every constant comes from the contract sources
 * (lib/contracts/generated/constants.ts), so a rule changed in Solidity cannot be left behind on the site.
 * Units: USDC and USD amounts 6 decimals; shares 18 decimals; prices USDC per share with 18 decimals (PRICE_SCALE);
 * `*Bps` basis points, `*Ppm` millionths.
 */
export const BPS = V.BPS;
/** Millionths: the platform entry fee's unit (1 = 0.0001%). */
export const PPM = V.PPM;
export const PRICE_SCALE = V.PRICE_SCALE;
/** Durations in seconds. The taker fee and the minimum deposit or withdrawal are platform tunables
 *  (VaultFactory.tunables, lib/hooks/usePlatformTunables). */
export const WITHDRAWAL_GRACE_S = Number(V.WITHDRAWAL_GRACE);
export const EMERGENCY_STEP_S = Number(V.EMERGENCY_STEP_DELAY);
/** Holders a `distribute` call pays: about 1.1M gas measured for 25 with a mock USDC, well inside a 3M small block
 *  (knowledge W9), leaving room for the real USDC contract's heavier transfer. */
export const DISTRIBUTE_BATCH = 25n;
/** Least idle USDC (6 decimals) that starts another distribution round after the first (OpenVault DUST_USD). */
export const MIN_ROUND_USDC = V.DUST_USD;
/** HyperCore refuses orders under 10 USD: a withdrawal's close slice below it is charged but not sent (VaultMath). */
export const MIN_CLOSE_SLICE = C.MIN_ORDER_USD;

export { HL_MAKER_FEE_PCT, HL_SPOT_TAKER_FEE_PCT, HL_TAKER_FEE_PCT, MIN_USEFUL_DEPOSIT } from '@/lib/config/constants';

/** What `shares` are worth at `price` (USDC): lib/math/units, shared with the indexer (the same as `valueOf`). */
export { sharesValue } from '@/lib/math/units';
import { leverage as leverageOf, marginOf, marginUsage, positionsSummary } from '@/lib/math/exposure';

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
const MASK_128 = (1n << 128n) - 1n;

/*//////////////////////////////////////////////////////////////
                    One asset function, one price
//////////////////////////////////////////////////////////////*/

/** What the one asset function reads (VaultMath.Assets): E, R, O, T, C (signed), U, G⁺, G⁻ and the share supply. */
export type Assets = {
  evm: bigint;
  reserved: bigint;
  owed: bigint;
  transit: bigint;
  core: bigint;
  unsellable: bigint;
  gapUp: bigint;
  gapDown: bigint;
  supply: bigint;
};

/** A = E − R − O + T + C: what the shares are worth at the mark (signed). */
export function assets(a: Assets): bigint {
  return a.evm - a.reserved - a.owed + a.transit + a.core;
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

/** What `shares` are worth at `price_` (USDC, 6 decimals). */
export function valueOf(shares: bigint, price_: bigint): bigint {
  return mulDiv(shares, price_, PRICE_SCALE);
}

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

/** Notional of a withdrawal's share (`num / den`) of the positions: `charged`, what its closing charge is on, every
 *  slice; `sendable`, the slices that reach the exchange minimum, what its closing round sends. With `perPosition`
 *  (Strict mode) each perp's slice is sized in whole size units at the price its close is banded from (`perps`: size
 *  in the high 128 bits, raw price in the low 128); otherwise (Agent mode) its share of `perpNotional` counts. Each
 *  tracked token's value (`spots`) adds its share. A slice under the minimum is charged but not sent. */
export function closeNotional(
  perps: readonly bigint[],
  perpNotional: bigint,
  spots: readonly bigint[],
  perPosition: boolean,
  num: bigint,
  den: bigint,
): readonly [charged: bigint, sendable: bigint] {
  let charged = 0n;
  let sendable = 0n;
  if (perPosition) {
    for (const p of perps) {
      const slice_ = mulDiv(p >> 128n, num, den) * (p & MASK_128);
      charged += slice_;
      if (slice_ >= MIN_CLOSE_SLICE) sendable += slice_;
    }
  } else {
    charged = mulDiv(perpNotional, num, den);
    sendable = charged;
  }
  for (const s of spots) {
    const slice_ = mulDiv(s, num, den);
    charged += slice_;
    if (slice_ >= MIN_CLOSE_SLICE) sendable += slice_;
  }
  return [charged, sendable];
}

/** A withdrawal burning `burned` shares at exit price `pOut` whose closes send `notional`: `gross`, what the shares
 *  are worth; `charge`, the fixed closing charge, (the withdrawer's slippage band + the platform's taker fee + the
 *  vault's close fee) × `notional`, at most `gross`, kept by the vault; `paid`, what the withdrawal is owed. */
export function exit(
  burned: bigint,
  pOut: bigint,
  notional: bigint,
  slipBps: bigint,
  takerBps: bigint,
  closeBps: bigint,
): readonly [gross: bigint, charge: bigint, paid: bigint] {
  const gross = valueOf(burned, pOut);
  const charge = min((notional * (slipBps + takerBps + closeBps)) / BPS, gross);
  return [gross, charge, gross - charge];
}

/** The resolution of a withdrawal whose closes sent `sent` notional of which `filled` filled: what stays of its
 *  `paid`, its `burned` shares and its `feeShares`; the rest goes back to the owner, uncharged. A round that sent
 *  nothing resolves in full. */
export function resolve(
  paid: bigint,
  burned: bigint,
  feeShares: bigint,
  filled: bigint,
  sent: bigint,
): readonly [
  filledBps: bigint,
  assetsKept: bigint,
  sharesKept: bigint,
  feeKept: bigint,
  sharesBack: bigint,
  feeBack: bigint,
] {
  if (sent === 0n || filled >= sent) return [BPS, paid, burned, feeShares, 0n, 0n];
  const sharesKept = mulDiv(burned, filled, sent);
  const feeKept = mulDiv(feeShares, filled, sent);
  return [
    mulDiv(BPS, filled, sent),
    mulDiv(paid, filled, sent),
    sharesKept,
    feeKept,
    burned - sharesKept,
    feeShares - feeKept,
  ];
}

/** What filled of one slice: its `notional` times the part of `part` the position or balance fell by since `before`,
 *  to `now_` (nothing if it did not fall; all of it if it fell by more). */
export function filledOf(before: bigint, part: bigint, now_: bigint, notional: bigint): bigint {
  const closed = before > now_ ? before - now_ : 0n;
  return mulDiv(notional, min(closed, part), part);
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
  if (notional >= MIN_CLOSE_SLICE) return [part, notional];
  if (!grow) return [0n, 0n];
  part = min(mulDivCeil(MIN_CLOSE_SLICE, unit, px), size);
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
  pendingBurned: bigint,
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
  // The leader's floor counts the shares of unresolved withdrawals, which may come back (pendingBurned).
  const floor = ceilDiv((supply + pendingBurned) * minShareBps, BPS);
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
 *  the share supply; the vault's entry value is read back from them. */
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

/** Whether the share price is past the drawdown limit (`belowDrawdown`): from the daily checkpoint, or twice the
 *  limit (at most 90%) from the peak. Never when the stop is off. */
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

/** Shares of a withdrawal that go to the leader and the platform (`perfFeeShares`): performanceFeeBps of the holder's
 *  own gain above the average price they paid (entryPrice), rounded down. The leader pays none. */
export function performanceFeeShares(input: {
  shares: bigint;
  price: bigint;
  entryPrice: bigint;
  performanceFeeBps: number;
  isLeader: boolean;
}): bigint {
  return perfFeeShares(input.shares, input.entryPrice, input.price, BigInt(input.performanceFeeBps), input.isLeader);
}

/**
 * What a withdrawal of `shares` pays, as OpenVaultQueue.withdraw: the performance fee on the holder's own gain is set
 * aside as shares for the leader and the platform (`perfFeeShares`), the rest is burned at `price` (the leaver's
 * side of quotePrices). Every withdrawal closes its share of every position, sized on the shares it burns
 * (`closeNotional`): its share of each perp position and held token is charged, and the slices that reach the
 * exchange's 10 USD minimum are sent (a smaller one stays with the holders who remain, paid for as if closed; an
 * API vault sends its whole share of the perps). The fixed closing charge (`exit`) is the slippage band the
 * withdrawer chose + the platform's taker fee + the vault's close fee on all of that notional, at most the gross, and
 * is kept by the vault whatever the closes cost. Amounts in USDC (6 decimals); prices 18 decimals per share. A
 * public vault's contract sizes each perp slice in whole size units, so its notional can differ from this one by a
 * size step.
 */
export function withdrawQuote(input: {
  shares: bigint;
  price: bigint;
  /** The withdrawer's average entry price (OpenVault.entryPrice), and whether they are the leader. */
  entryPrice: bigint;
  isLeader: boolean;
  strict: boolean;
  performanceFeeBps: number;
  closeFeeBps: number;
  /** The band of the closes, the withdrawer's choice (withdraw's maxSlippageBps). */
  maxSlippageBps: number;
  /** VaultFactory.tunables().takerFeeBps. */
  takerFeeBps: number;
  supply: bigint;
  /** Notional (USDC) of each open perp position, and the value of each held token other than USDC. */
  perps: readonly bigint[];
  spots: readonly bigint[];
}) {
  const { price: pOut, supply } = input;
  const feeShares = performanceFeeShares(input);
  const burned = input.shares - feeShares;
  const perpNotional = input.perps.reduce((sum, n) => sum + n, 0n);
  const [closedNotional, sendable] =
    supply > 0n
      ? input.strict
        ? closeNotional([], 0n, [...input.perps, ...input.spots], true, burned, supply)
        : closeNotional([], perpNotional, input.spots, false, burned, supply)
      : [0n, 0n];
  const sent = (notional: bigint, perp: boolean) => {
    const slice_ = supply > 0n ? (notional * burned) / supply : 0n;
    return perp && !input.strict ? slice_ > 0n : slice_ >= MIN_CLOSE_SLICE;
  };
  const sliceCount = input.perps.filter((n) => sent(n, true)).length + input.spots.filter((n) => sent(n, false)).length;
  const [gross, closeCharge, assets] = exit(
    burned,
    pOut,
    closedNotional,
    BigInt(input.maxSlippageBps),
    BigInt(input.takerFeeBps),
    BigInt(input.closeFeeBps),
  );
  return {
    gross,
    feeShares,
    performanceFee: valueOf(feeShares, pOut),
    /** Its share of every position, what the closing charge is on. */
    closedNotional,
    /** The slices its closing round sends (a public vault sends them over several calls past CLOSES_PER_CALL). */
    sendable,
    closes: sendable > 0n,
    sliceCount,
    closeCharge,
    assets,
  };
}

/**
 * Most shares the leader can withdraw now, as OpenVault._requireLeaderMayExit after the burn: the leader keeps
 * minShareBps of the shares left, (L − s)·BPS ≥ (S − s)·m  ⇒  s ≤ (L·BPS − S·m) / (BPS − m). Null when the rule does
 * not apply (no minimum, or the vault is stopped).
 */
export function leaderWithdrawCap(input: {
  leaderShares: bigint;
  supply: bigint;
  minShareBps: number;
  stopped: boolean;
  /** Shares burned by withdrawals not resolved yet (OpenVault.pendingBurned): a cancelled part brings them back,
   *  so the contract counts them with the supply. */
  pendingBurned?: bigint;
}): bigint | null {
  const m = BigInt(input.minShareBps);
  if (input.stopped || m === 0n) return null;
  const room = input.leaderShares * BPS - (input.supply + (input.pendingBurned ?? 0n)) * m;
  if (room <= 0n) return 0n;
  const cap = room / (BPS - m);
  return cap < input.leaderShares ? cap : input.leaderShares;
}

/** The figures on a vault's hero, from its HyperCore account (USD numbers). */
export function accountFigures(positions: CorePositionView[], accountValue: number | null, marginUsed: number) {
  const summary = positionsSummary(positions.map((p) => ({ ...p, marginUsed: null })));
  const { unrealizedPnl: unrealized, long, short, notionalUsd: gross } = summary;
  const margin = positions.reduce((sum, p) => sum + marginOf(p), 0);
  const distances = positions
    .filter((p) => p.liquidationPx !== null && p.markPx > 0)
    .map((p) => Math.abs(p.markPx - (p.liquidationPx as number)) / p.markPx);
  return {
    unrealized,
    roe: margin > 0 ? unrealized / margin : 0,
    inProfit: positions.filter((p) => p.unrealizedPnl >= 0).length,
    fundingKnown: positions.some((p) => p.funding !== null),
    funding: positions.reduce((sum, p) => sum + (p.funding ?? 0), 0),
    long,
    short,
    gross,
    net: long - short,
    leverage: leverageOf(gross, accountValue),
    usage: marginUsage(marginUsed, accountValue),
    nearestLiquidation: distances.length ? Math.min(...distances) : null,
  };
}

/**
 * Most USDC someone other than the leader can deposit now: the contract refuses a deposit whose shares would leave the
 * leader under minShareBps, L·BPS ≥ (S + s)·m  ⇒  s ≤ L·BPS/m − S = room, where s are the shares it mints (`mint`):
 * with k the part of the deposit left after both fees and f the entry fee's part, s = k·x·S / (A + f·x), so
 * x ≤ room·A / (k·S − room·f). Null when there is no limit (no minimum, the depositor is the leader, or no deposit
 * can reach the room).
 */
export function depositCap(input: {
  leaderShares: bigint;
  supply: bigint;
  minShareBps: number;
  price: bigint;
  entryFeeBps: number;
  platformEntryFeePpm: number;
  isLeader: boolean;
  /** Shares burned by withdrawals not resolved yet (OpenVault.pendingBurned), counted with the supply. */
  pendingBurned?: bigint;
}): bigint | null {
  const m = BigInt(input.minShareBps);
  if (input.isLeader || m === 0n) return null;
  if (input.price === 0n) return 0n;
  const room = (input.leaderShares * BPS) / m - input.supply - (input.pendingBurned ?? 0n);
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
