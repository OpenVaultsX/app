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

export type MoreDex = { index: number; name: string; label: string; markets: number };
export type MoreSpot = { spotIndex: number; token: number; label: string };

/**
 * The markets the terminal lists for a vault: only what the vault is allowed and set up to trade, never Hyperliquid's
 * whole list (search, favourites and the first pick all use it).
 *  - Public vault: the markets listed at creation (main perps, HIP-3 perps and spot pairs among them).
 *  - API vault: main-dex perps; HIP-3 perps of the dexes the vault counts in its NAV; spot pairs of the tokens it
 *    counts. An API vault's spot token is counted only once the leader tracks it (OpenVaultOps.trackSpot; strict vaults
 *    track a listed token on its first buy, API vaults never by themselves), and a dex only once added (addPerpDex).
 * `more` is what an API vault could add: platform-allowed HIP-3 dexes not tracked yet, and allowed spot pairs set
 * before the vault was created whose token it does not track.
 */
export function terminalMarkets(input: TerminalMarketsInput): {
  tradable: Market[];
  more: { dexes: MoreDex[]; spots: MoreSpot[] };
} {
  const { all } = input;
  if (input.strict) {
    const listed = new Set(input.listed);
    return { tradable: all.filter((m) => listed.has(m.asset)), more: { dexes: [], spots: [] } };
  }
  const dexes = new Set(input.trackedDexes);
  const spots = new Set(input.trackedSpots);
  const tradable = all.filter((m) => {
    if (isHip3Asset(m.asset)) return dexes.has(hip3DexOf(m.asset));
    if (isSpotAsset(m.asset)) return spots.has(spotIndexOf(m.asset));
    return m.kind === 'perp';
  });
  const moreDexes = input.allowedDexes
    .filter((index) => index > 0 && !dexes.has(index))
    .flatMap((index) => {
      const markets = all.filter((m) => isHip3Asset(m.asset) && hip3DexOf(m.asset) === index);
      if (!markets.length) return [];
      const name = markets[0].coin.split(':')[0];
      return [{ index, name, label: markets[0].dex ?? name, markets: markets.length }];
    });
  const moreSpots = input.allowedSpots
    .filter(
      (s) => !spots.has(s.spotIndex) && s.setAt !== null && input.createdBlock !== null && s.setAt < input.createdBlock,
    )
    .flatMap((s) => {
      const market = all.find((m) => isSpotAsset(m.asset) && spotIndexOf(m.asset) === s.spotIndex);
      return market?.token !== undefined ? [{ spotIndex: s.spotIndex, token: market.token, label: market.label }] : [];
    });
  return { tradable, more: { dexes: moreDexes, spots: moreSpots } };
}
