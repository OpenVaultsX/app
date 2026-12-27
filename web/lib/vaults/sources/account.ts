import type { InfoClient } from '@nktkas/hyperliquid';
import type { Address } from 'viem';

import type { PortfolioPeriod } from '@/lib/performance/portfolio';
import type { CoreAccountView, CoreOrderView, CorePositionView, PerDexView } from '@/lib/types/core';

/**
 * The HyperCore account read set for ANY address: a Hyperliquid vault, or one of our vault contracts (each owns the
 * account at its own address). The one place that knows the info API's request names for an account; the three
 * providers (lib/vaults/providers) and the hooks build on it.
 *
 * Budget: every read here is one info request. The cadence lives in the hooks (useCoreAccount: one snapshot then the
 * WebSocket, 30 s safety refetch; portfolio: 60 s; referral: on demand), and each is cached by react-query under one key
 * per address (`accountKeys`), so every component on a page shares the same answer. The info API's per-IP weight
 * budget is not in docs/knowledge yet (APP_MAP item 15): keep the request count per page small and fixed.
 */

/** The info-client methods this module uses (a test passes a stub answering from fixtures). */
export type AccountInfo = Pick<
  InfoClient,
  'clearinghouseState' | 'spotClearinghouseState' | 'frontendOpenOrders' | 'portfolio' | 'referral'
>;

type PerpsState = Awaited<ReturnType<InfoClient['clearinghouseState']>>;
type SpotState = Awaited<ReturnType<InfoClient['spotClearinghouseState']>>;
type OpenOrders = Awaited<ReturnType<InfoClient['frontendOpenOrders']>>;

/** react-query keys, one per address (and dex set), shared by every component that reads the same account. */
export const accountKeys = {
  core: (user: Address | undefined, local: boolean, dexes: readonly string[] = []) =>
    ['core-account', user?.toLowerCase(), local, dexes.join(',')] as const,
  portfolio: (user: Address | undefined) => ['portfolio', user?.toLowerCase()] as const,
  referral: (user: Address | undefined) => ['referral', user?.toLowerCase()] as const,
};

/** One dex's clearinghouseState as the UI shows it; `dex` null for the main dex. */
export function perDexView(perps: PerpsState, dex: string | null, openOrders: OpenOrders = []): PerDexView {
  return {
    dex,
    accountValue: Number(perps.marginSummary.accountValue),
    marginUsed: Number(perps.marginSummary.totalMarginUsed),
    withdrawable: Number(perps.withdrawable),
    exposure: Number(perps.marginSummary.totalNtlPos),
    maintenanceMargin: Number(perps.crossMaintenanceMarginUsed),
    positions: perps.assetPositions
      .filter((p) => Number(p.position.szi) !== 0)
      .map(({ position }): CorePositionView => ({
        coin: position.coin,
        dex,
        size: Number(position.szi),
        entryPx: Number(position.entryPx),
        positionValue: Number(position.positionValue),
        unrealizedPnl: Number(position.unrealizedPnl),
        liquidationPx: position.liquidationPx === null ? null : Number(position.liquidationPx),
        leverage: position.leverage.value,
        leverageType: position.leverage.type === 'isolated' ? 'isolated' : 'cross',
        markPx: Number(position.positionValue) / Math.abs(Number(position.szi)),
        roe: Number(position.returnOnEquity),
        // Hyperliquid reports funding paid as positive.
        funding: -Number(position.cumFunding.sinceOpen),
      })),
    openOrders: ordersView(openOrders),
  };
}

/** One dex's margin and positions without its orders (a clearinghouseState stream update carries no orders). */
export function perpsPart(perps: PerpsState, dex: string | null): Omit<PerDexView, 'dex' | 'openOrders'> {
  const view: Partial<PerDexView> = perDexView(perps, dex);
  delete view.openOrders;
  delete view.dex;
  return view as Omit<PerDexView, 'dex' | 'openOrders'>;
}

export function ordersView(openOrders: OpenOrders): CoreOrderView[] {
  return openOrders.map((order) => ({
    oid: order.oid,
    coin: order.coin,
    side: order.side,
    limitPx: order.limitPx,
    sz: order.sz,
    orderType: order.orderType,
    origSz: order.origSz,
    reduceOnly: order.reduceOnly,
    timestamp: order.timestamp,
    trigger: order.isTrigger ? order.triggerCondition : null,
    triggerPx: order.isTrigger ? Number(order.triggerPx) : null,
    positionTpsl: Boolean(order.isPositionTpsl),
    cloid: order.cloid,
  }));
}

export function spotView(spot: SpotState): CoreAccountView['spot'] {
  return spot.balances
    .filter((b) => Number(b.total) !== 0)
    .map((b) => ({ coin: b.coin, total: Number(b.total), entryNtl: Number(b.entryNtl) }));
}

/**
 * The account across its dexes: margin figures from the main dex (what the terminal's account panel shows), positions
 * and orders of every dex (main first), exposure summed over all of them. An order listed by two reads counts once.
 */
export function mergeAccount(dexes: readonly PerDexView[], spot: CoreAccountView['spot']): CoreAccountView {
  const ordered = [...dexes].sort((a, b) => (a.dex === null ? -1 : b.dex === null ? 1 : 0));
  const main = ordered.find((d) => d.dex === null);
  const seen = new Set<number>();
  const openOrders = ordered
    .flatMap((d) => d.openOrders)
    .filter((o) => (seen.has(o.oid) ? false : (seen.add(o.oid), true)));
  return {
    accountValue: main?.accountValue ?? 0,
    marginUsed: main?.marginUsed ?? 0,
    withdrawable: main?.withdrawable ?? 0,
    maintenanceMargin: main?.maintenanceMargin ?? null,
    exposure: ordered.reduce((sum, d) => sum + d.exposure, 0),
    positions: ordered.flatMap((d) => d.positions),
    openOrders,
    spot,
    dexes: ordered,
  };
}

/** The view with part of one dex replaced (a WebSocket update for that dex: its margin and positions, or its resting
 *  orders) and the merged figures recomputed. A dex the view does not hold is ignored. */
export function patchDex(
  view: CoreAccountView,
  dex: string | null,
  part: Partial<Omit<PerDexView, 'dex'>>,
): CoreAccountView {
  const current = view.dexes?.find((d) => d.dex === dex);
  if (!current || !view.dexes) return view;
  return mergeAccount(
    view.dexes.map((d) => (d === current ? { ...current, ...part } : d)),
    view.spot,
  );
}

/**
 * The account now: the main dex plus each HIP-3 dex in `dexes` (short names, e.g. the dexes a vault tracks in its NAV),
 * spot balances and resting orders. 2 + 2 × dexes requests (clearinghouseState and frontendOpenOrders per dex).
 */
export async function readAccount(
  info: AccountInfo,
  user: Address,
  dexes: readonly string[],
): Promise<CoreAccountView> {
  const all: (string | null)[] = [null, ...dexes];
  const [spot, ...perDex] = await Promise.all([
    info.spotClearinghouseState({ user }),
    ...all.map(async (dex) => {
      const params = dex === null ? { user } : { user, dex };
      const [perps, orders] = await Promise.all([info.clearinghouseState(params), info.frontendOpenOrders(params)]);
      return perDexView(perps, dex, orders);
    }),
  ]);
  return mergeAccount(perDex, spotView(spot));
}

/** A `portfolio` answer as [window name, period] pairs (day…allTime and perpDay…perpAllTime). One request. */
export async function readPortfolio(info: AccountInfo, user: Address): Promise<[string, PortfolioPeriod][]> {
  const answer = await info.portfolio({ user });
  return answer.map(([name, period]) => [name, period as PortfolioPeriod]);
}

/** The referral code the account uses, or null when none is set (live: our first vault, 2026-12-27). One request. */
export async function readReferral(info: AccountInfo, user: Address): Promise<string | null> {
  return (await info.referral({ user })).referredBy?.code ?? null;
}

/**
 * Short names of the HIP-3 dexes in `tracked` (dex indexes, e.g. OpenVault.lists()[1]; 0 is the main dex), from
 * Hyperliquid's perpDexs list (index i = dex i; entry 0 is null).
 */
export function dexNames(
  tracked: readonly number[],
  perpDexs: readonly ({ name: string } | null)[] | undefined,
): string[] {
  if (!perpDexs) return [];
  return [...new Set(tracked)].flatMap((index) => {
    const dex = index > 0 ? perpDexs[index] : null;
    return dex ? [dex.name] : [];
  });
}
