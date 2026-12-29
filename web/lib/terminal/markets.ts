import { hip3DexOf, isHip3Asset, isSpotAsset, spotIndexOf, type Market } from '@/lib/types/market';

/** What decides the terminal's market list for one vault. */
export type TerminalMarketsInput = {
  /** Every Hyperliquid market (useMarkets). */
  all: readonly Market[];
  /** Public (Strict) vault. */
  strict: boolean;
  /** Strict: the markets listed at creation (asset ids). */
  listed: readonly number[];
  /** API: the perp dexes the vault counts in its NAV (OpenVault.lists()[1]; 0 = main). */
  trackedDexes: readonly number[];
  /** API: the spot pairs whose token the vault counts (OpenVault.lists()[2] spot indexes). */
  trackedSpots: readonly number[];
  /** The platform's allowlists (VaultFactory): HIP-3 dexes now allowed; spot pairs with an oracle and when each was set. */
  allowedDexes: readonly number[];
  allowedSpots: readonly { spotIndex: number; setAt: bigint | null }[];
  /** The vault's creation block: an API vault may track only pairs set before it (OpenVaultOps.trackSpot). */
  createdBlock: bigint | null;
};

/** What puts an inactive market into the vault's NAV: its whole HIP-3 dex (addPerpDex) or its spot token (trackSpot). */
export type MarketAddition =
  | { kind: 'dex'; dex: number; name: string; label: string; markets: number }
  | { kind: 'spot'; spotIndex: number; token: number; label: string };

/** A row of the market picker: the market, whether the vault may trade it now, and if not, what would add it. */
export type TerminalMarket = Market & { active: boolean; add?: MarketAddition };

/**
 * The markets the terminal lists for a vault, never Hyperliquid's whole list. Active rows are what the vault is allowed
 * and set up to trade (favourites and the first pick use only them):
 *  - Public vault: the markets listed at creation (main perps, HIP-3 perps and spot pairs among them); nothing else.
 *  - API vault: main-dex perps; HIP-3 perps of the dexes the vault counts in its NAV; spot pairs of the tokens it
 *    counts. An API vault's spot token is counted only once the leader tracks it (OpenVaultOps.trackSpot; strict vaults
 *    track a listed token on its first buy, API vaults never by themselves), and a dex only once added (addPerpDex).
 * Inactive rows are what an API vault could add: every market of a platform-allowed HIP-3 dex not tracked yet (its
 * `add` names the dex and how many markets come with it), and allowed spot pairs set before the vault was created
 * whose token it does not track. Money traded on a dex or token the contract does not read would be missing from the
 * share price, so these stay inactive until added.
 */
export function terminalMarkets(input: TerminalMarketsInput): { tradable: Market[]; markets: TerminalMarket[] } {
  const { all } = input;
  if (input.strict) {
    const listed = new Set(input.listed);
    const tradable = all.filter((m) => listed.has(m.asset));
    return { tradable, markets: tradable.map((m) => ({ ...m, active: true })) };
  }
  const dexes = new Set(input.trackedDexes);
  const spots = new Set(input.trackedSpots);
  const tradable = all.filter((m) => {
    if (isHip3Asset(m.asset)) return dexes.has(hip3DexOf(m.asset));
    if (isSpotAsset(m.asset)) return spots.has(spotIndexOf(m.asset));
    return m.kind === 'perp';
  });
  const additions = new Map<number, MarketAddition>();
  for (const index of input.allowedDexes) {
    if (index <= 0 || dexes.has(index)) continue;
    const markets = all.filter((m) => isHip3Asset(m.asset) && hip3DexOf(m.asset) === index);
    if (!markets.length) continue;
    const name = markets[0].coin.split(':')[0];
    const add: MarketAddition = {
      kind: 'dex',
      dex: index,
      name,
      label: markets[0].dex ?? name,
      markets: markets.length,
    };
    for (const m of markets) additions.set(m.asset, add);
  }
  for (const s of input.allowedSpots) {
    if (spots.has(s.spotIndex) || s.setAt === null || input.createdBlock === null || s.setAt >= input.createdBlock)
      continue;
    const market = all.find((m) => isSpotAsset(m.asset) && spotIndexOf(m.asset) === s.spotIndex);
    if (market?.token === undefined) continue;
    additions.set(market.asset, { kind: 'spot', spotIndex: s.spotIndex, token: market.token, label: market.label });
  }
  // Hyperliquid's own order, active and inactive together: the picker sorts them.
  const markets = all.flatMap((m): TerminalMarket[] => {
    const add = additions.get(m.asset);
    if (add) return [{ ...m, active: false, add }];
    return tradable.includes(m) ? [{ ...m, active: true }] : [];
  });
  return { tradable, markets };
}

/** Whether the picker's search finds a market: by its name, its coin key ("xyz:TSLA") or its HIP-3 dex ("Paragon"). */
export function marketMatches(market: Market, query: string): boolean {
  const q = query.trim().toUpperCase();
  if (!q) return true;
  return [market.label, market.coin, market.dex ?? ''].some((text) => text.toUpperCase().includes(q));
}

/**
 * Who may add a market from the picker: the leader of an API vault that is not stopped. A public vault's list is fixed
 * at creation; after the emergency stop the contract refuses addPerpDex and trackSpot (ARCHITECTURE.md, section 5).
 */
export const canAddMarkets = (vault: { isLeader: boolean; strict: boolean; emergency: boolean }) =>
  vault.isLeader && !vault.strict && !vault.emergency;
