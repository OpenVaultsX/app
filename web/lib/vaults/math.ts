import { queueConstants, valuationConstants, vaultConstants as V } from '@/lib/contracts/generated/constants';
import type { CorePositionView } from '@/lib/types/core';

/**
 * Every formula the site shares with the contracts lives here, and every constant comes from the contract sources
 * (lib/contracts/generated/constants.ts), so a rule changed in Solidity cannot be left behind on the site.
 * Amounts in USDC (6 decimals), shares 18 decimals, prices USDC per share with 18 decimals.
 */
export const BPS = V.BPS;
export const PRICE_SCALE = V.PRICE_SCALE;
/** Durations in seconds. The taker fee, close retry delay and minimum withdrawal are platform tunables now
 *  (VaultFactory.tunables, lib/hooks/usePlatformTunables). */
export const WITHDRAWAL_GRACE_S = Number(V.WITHDRAWAL_GRACE);
export const EMERGENCY_STEP_S = Number(V.EMERGENCY_STEP_DELAY);
export const PRICE_CONFIRM_S = Number(V.PRICE_CONFIRM_DELAY);
/** Longest gap between two drawdown sightings before the confirmation starts again (PRICE_CONFIRM_DELAY / 4). */
export const SIGHTING_GAP_S = PRICE_CONFIRM_S / 4;
/** Holders a `distribute` call pays: about 1.1M gas measured for 25 with a mock USDC, well inside a 3M small block
 *  (knowledge W9), leaving room for the real USDC contract's heavier transfer. */
export const DISTRIBUTE_BATCH = 25n;
/** Least idle USDC (6 decimals) that starts another distribution round after the first (OpenVault DUST_USD). */
export const MIN_ROUND_USDC = 10_000_000n;

export { HL_MAKER_FEE_PCT, HL_SPOT_TAKER_FEE_PCT, HL_TAKER_FEE_PCT, MIN_USEFUL_DEPOSIT } from '@/lib/config/constants';

/** What `shares` are worth at `price` (USDC). */
export function sharesValue(shares: bigint, price: bigint): bigint {
  return (shares * price) / PRICE_SCALE;
}

/** Shares a deposit gets at `price`, as OpenVault: the platform fee comes off first, then the entry fee. */
export function depositQuote(input: {
  assets: bigint;
  price: bigint;
  entryFeeBps: number;
  platformEntryFeeBps: number;
}) {
  const platformFee = (input.assets * BigInt(input.platformEntryFeeBps)) / BPS;
  const net = input.assets - platformFee;
  const entryFee = (net * BigInt(input.entryFeeBps)) / BPS;
  const shares = input.price > 0n ? ((net - entryFee) * PRICE_SCALE) / input.price : 0n;
  return { platformFee, entryFee, shares };
}

/** Whether the drawdown stop is off: a limit of 100% (OpenVault._belowDrawdown never fires). */
export const drawdownStopOff = (maxDrawdownBps: number) => maxDrawdownBps >= Number(BPS);

/** Whether the share price is past the drawdown limit, as OpenVault._belowDrawdown: from the daily checkpoint, or
 *  twice the limit (at most 90%) from the peak. Never when the stop is off. */
export function pastDrawdownLimit(input: {
  price: bigint;
  checkpointPrice: bigint;
  peakPrice: bigint;
  maxDrawdownBps: number;
}): boolean {
  if (drawdownStopOff(input.maxDrawdownBps)) return false;
  const limit = BigInt(input.maxDrawdownBps);
  const fromPeak = 2n * limit < 9000n ? 2n * limit : 9000n;
  return (
    input.price * BPS < input.checkpointPrice * (BPS - limit) || input.price * BPS < input.peakPrice * (BPS - fromPeak)
  );
}

/** The emergency close's price band `secondsStopped` after the stop, in bps (OpenVault.emergencyClose). */
export function emergencyBandBps(secondsStopped: number): number {
  const band =
    Number(V.EMERGENCY_BAND_START_BPS) + Math.floor((secondsStopped * Number(V.EMERGENCY_BAND_PER_HOUR_BPS)) / 3600);
  return Math.min(band, Number(V.EMERGENCY_PRICE_BAND_BPS));
}

/**
 * Shares of a withdrawal that go to the leader and the platform, as OpenVault._performanceFeeShares: performanceFeeBps
 * of the holder's own gain above the average price they paid (entryPrice), rounded down. The leader pays none.
 */
export function performanceFeeShares(input: {
  shares: bigint;
  price: bigint;
  entryPrice: bigint;
  performanceFeeBps: number;
  isLeader: boolean;
}): bigint {
  const { shares, price, entryPrice } = input;
  if (input.isLeader || input.performanceFeeBps === 0 || price <= entryPrice) return 0n;
  return (shares * ((price - entryPrice) * BigInt(input.performanceFeeBps))) / (price * BPS);
}

/** HyperCore refuses orders under 10 USD: a close slice below it is not sent and not charged (CoreValuation). */
export const MIN_CLOSE_SLICE = valuationConstants.MIN_ORDER_NOTIONAL;
/** Most a strict round that cannot be measured keeps, in bps of the withdrawal (OpenVaultQueue.MAX_HOLD_BPS). It no
 *  longer caps the hold: a measured cost is charged in full. */
export const MAX_HOLD_BPS = queueConstants.MAX_HOLD_BPS;
/** Share of the hold an unmeasured round keeps (OpenVaultQueue.UNMEASURED_KEEP_BPS): one estimate for everyone. */
export const UNMEASURED_KEEP_BPS = queueConstants.UNMEASURED_KEEP_BPS;

/**
 * What a withdrawal of `shares` pays, mirroring OpenVaultQueue.withdraw: the performance fee on the holder's own gain
 * moves to the leader and the platform as shares, the rest is burned at `price` (the leaver's side of quotePrices).
 * Every withdrawal closes its share of every position, sized on the shares it burns: a Public (strict) vault the
 * slices of its active perps and tokens that reach the exchange's 10 USD minimum (smaller ones are skipped and cost
 * nothing), an API vault its share of every position. It pays the leader's close fee on that notional; a Public vault
 * also holds back the whole worst case (close slippage + the platform's taker fee on that notional, at most what is
 * left of the withdrawal) and pays back what the closes did not cost once its round is measured (`heldBack` is the
 * most that can come back). A round that cannot be measured keeps `unmeasuredKeep` (half the hold, at most 5% of the
 * withdrawal) instead. An API vault pays the taker fee and holds nothing back.
 * Amounts in USDC (6 decimals); prices 18 decimals per share. The contract sizes perp slices in whole size units, so
 * its notional can differ from this one by a size step.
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
  closeSlippageBps: number;
  /** VaultFactory.tunables().takerFeeBps. */
  takerFeeBps: number;
  supply: bigint;
  /** Notional (USDC) of each open perp position and held token. */
  notionals: readonly bigint[];
}) {
  const { price, supply } = input;
  const feeShares = performanceFeeShares(input);
  const burned = input.shares - feeShares;
  const gross = sharesValue(burned, price);
  const performanceFee = sharesValue(feeShares, price);
  const slices =
    supply > 0n
      ? input.notionals
          .map((notional) => (notional * burned) / supply)
          .filter((slice) => (input.strict ? slice >= MIN_CLOSE_SLICE : slice > 0n))
      : [];
  const closedNotional = slices.reduce((sum, slice) => sum + slice, 0n);
  const min = (a: bigint, b: bigint) => (a < b ? a : b);
  const feeBps = BigInt(input.closeFeeBps + (input.strict ? 0 : input.takerFeeBps));
  const closeFee = closedNotional > 0n ? min((closedNotional * feeBps) / BPS, gross) : 0n;
  const heldBack =
    input.strict && closedNotional > 0n
      ? min((closedNotional * BigInt(input.closeSlippageBps + input.takerFeeBps)) / BPS, gross - closeFee)
      : 0n;
  const unmeasuredKeep = min((heldBack * UNMEASURED_KEEP_BPS) / BPS, (gross * MAX_HOLD_BPS) / BPS);
  return {
    gross,
    feeShares,
    performanceFee,
    closes: closedNotional > 0n,
    closedNotional,
    /** Slices the closes send (the strict round goes out over several calls past CLOSES_PER_CALL of them). */
    sliceCount: slices.length,
    closeFee: closeFee + heldBack,
    heldBack,
    unmeasuredKeep,
    assets: gross - closeFee - heldBack,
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
}): bigint | null {
  const m = BigInt(input.minShareBps);
  if (input.stopped || m === 0n) return null;
  const room = input.leaderShares * BPS - input.supply * m;
  if (room <= 0n) return 0n;
  const cap = room / (BPS - m);
  return cap < input.leaderShares ? cap : input.leaderShares;
}

/** The figures on a vault's hero, from its HyperCore account (USD numbers). */
export function accountFigures(positions: CorePositionView[], accountValue: number | null, marginUsed: number) {
  const unrealized = positions.reduce((sum, p) => sum + p.unrealizedPnl, 0);
  const margin = positions.reduce((sum, p) => sum + p.positionValue / p.leverage, 0);
  const long = positions.filter((p) => p.size > 0).reduce((sum, p) => sum + p.positionValue, 0);
  const short = positions.filter((p) => p.size < 0).reduce((sum, p) => sum + p.positionValue, 0);
  const gross = long + short;
  const equity = accountValue ?? 0;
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
    leverage: equity > 0 ? gross / equity : null,
    usage: equity > 0 && accountValue !== null ? marginUsed / equity : null,
    nearestLiquidation: distances.length ? Math.min(...distances) : null,
  };
}

/**
 * Most USDC someone other than the leader can deposit now: the contract refuses a deposit whose shares would leave the
 * leader under minShareBps, L·BPS ≥ (S + s)·m  ⇒  s ≤ L·BPS/m − S, where s are the shares it mints: the deposit after
 * the platform fee, then the entry fee, at the live price. Null when there is no limit (no minimum, or the depositor
 * is the leader).
 */
export function depositCap(input: {
  leaderShares: bigint;
  supply: bigint;
  minShareBps: number;
  price: bigint;
  entryFeeBps: number;
  platformEntryFeeBps: number;
  isLeader: boolean;
}): bigint | null {
  const m = BigInt(input.minShareBps);
  if (input.isLeader || m === 0n) return null;
  if (input.price === 0n) return 0n;
  const room = (input.leaderShares * BPS) / m - input.supply;
  if (room <= 0n) return 0n;
  const keep = (BPS - BigInt(input.platformEntryFeeBps)) * (BPS - BigInt(input.entryFeeBps));
  return (sharesValue(room, input.price) * BPS * BPS) / keep;
}
