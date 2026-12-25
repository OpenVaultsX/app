import { encodeAbiParameters, type Address, type Hex } from 'viem';

import { isMainPerpAsset } from '@/lib/types/market';

/**
 * Money on the vault's Hyperliquid account in places the share price does not count (the contract cannot see or
 * value them on-chain), read from the Hyperliquid API. An API key can move money there; until someone brings it back
 * the share price is lower by that much, so a withdrawal meanwhile is paid at the lower price.
 *
 * This is a hint on the page, not an on-chain fact: what the contract does with recover() is.
 */

/** CoreRecovery kinds (OpenVault.recover). */
export const RECOVER = { coreVault: 0, perpDex: 1, stake: 2, subAccount: 3, lend: 4, accountMode: 5 } as const;

export type OutsideKind = 'sub' | 'coreVault' | 'stake' | 'delegated' | 'lend' | 'dex' | 'mode' | 'token';

export type OutsideItem = {
  kind: OutsideKind;
  /** Sub-account or vault address, DEX name, token name. */
  where: string;
  /** USD value not counted in the share price (null when the page cannot price it). */
  usd: number | null;
  /** The part recover() brings back now; the rest only comes back once positions close or a lock ends. */
  recoverableUsd: number;
  /** recover() call that brings it back, when anyone can make one. */
  recover: { kind: number; args: Hex } | null;
  /** Bringing it back stops the vault for good: only the vault's API key could have put it there. */
  stops: boolean;
  /** When a Hyperliquid vault deposit can be withdrawn (ms), if still locked. */
  lockedUntil?: number;
};

export type OutsideInput = {
  agentMode: boolean;
  /** Perp DEX indexes and HyperCore vaults the vault tracks (the share price counts them). */
  trackedDexes: readonly number[];
  trackedVaults: readonly Address[];
  /** Spot tokens the vault tracks (token indexes), besides USDC. */
  trackedTokens: readonly number[];
  now: number;
  subAccounts: { address: Address; accountValue: number; withdrawable: number; spotUsdc: number }[];
  vaultEquities: { vault: Address; equity: number; lockedUntil: number }[];
  staking: { delegated: number; undelegated: number; pendingWithdrawal: number } | null;
  lendingUsdc: number;
  /** Perp DEXes other than the main one, by index. */
  dexes: { index: number; name: string; accountValue: number; withdrawable: number }[];
  /** Hyperliquid account mode: "disabled"/"default" is standard, which the share price formula assumes. */
  accountMode: string | null;
  /** Spot balances other than USDC and HYPE (HYPE is the vault's gas). */
  tokens: { token: number; coin: string; total: number }[];
};

const address = (value: Address) => encodeAbiParameters([{ type: 'address' }], [value]);
const lower = (value: string) => value.toLowerCase();

/** Everything outside the share price, largest first; empty when nothing is. */
export function outsideFunds(input: OutsideInput): OutsideItem[] {
  const items: OutsideItem[] = [];
  const tracked = new Set(input.trackedVaults.map(lower));

  for (const sub of input.subAccounts) {
    const total = sub.accountValue + sub.spotUsdc;
    if (total <= 0) continue;
    items.push({
      kind: 'sub',
      where: sub.address,
      usd: total,
      recoverableUsd: sub.withdrawable + sub.spotUsdc,
      recover: { kind: RECOVER.subAccount, args: address(sub.address) },
      stops: false,
    });
  }
  for (const equity of input.vaultEquities) {
    if (equity.equity <= 0 || tracked.has(lower(equity.vault))) continue;
    const locked = equity.lockedUntil > input.now * 1000;
    items.push({
      kind: 'coreVault',
      where: equity.vault,
      usd: equity.equity,
      recoverableUsd: locked ? 0 : equity.equity,
      // Called while locked it already stops the vault (the money is reported); a later call withdraws it.
      recover: { kind: RECOVER.coreVault, args: address(equity.vault) },
      stops: input.agentMode,
      lockedUntil: locked ? equity.lockedUntil : undefined,
    });
  }
  if (input.staking) {
    const { undelegated, delegated, pendingWithdrawal } = input.staking;
    if (undelegated > 0) {
      items.push({
        kind: 'stake',
        where: 'HYPE',
        usd: null,
        recoverableUsd: 0,
        recover: { kind: RECOVER.stake, args: '0x' },
        stops: input.agentMode,
      });
    }
    if (delegated + pendingWithdrawal > 0) {
      // Delegated HYPE can only be undelegated by the key; recover() reaches the undelegated balance only.
      items.push({ kind: 'delegated', where: 'HYPE', usd: null, recoverableUsd: 0, recover: null, stops: false });
    }
  }
  if (input.lendingUsdc > 0) {
    items.push({
      kind: 'lend',
      where: 'USDC',
      usd: input.lendingUsdc,
      recoverableUsd: input.lendingUsdc,
      recover: { kind: RECOVER.lend, args: '0x' },
      stops: input.agentMode,
    });
  }
  for (const dex of input.dexes) {
    if (dex.accountValue <= 0 || input.trackedDexes.includes(dex.index)) continue;
    items.push({
      kind: 'dex',
      where: dex.name,
      usd: dex.accountValue,
      recoverableUsd: dex.withdrawable,
      recover: { kind: RECOVER.perpDex, args: encodeAbiParameters([{ type: 'uint32' }], [dex.index]) },
      stops: false,
    });
  }
  if (input.accountMode && input.accountMode !== 'disabled' && input.accountMode !== 'default') {
    items.push({
      kind: 'mode',
      where: input.accountMode,
      usd: null,
      recoverableUsd: 0,
      recover: { kind: RECOVER.accountMode, args: '0x' },
      stops: false,
    });
  }
  for (const token of input.tokens) {
    if (token.total <= 0 || input.trackedTokens.includes(token.token)) continue;
    // Only a trade turns it back into USDC; the contract values it at zero.
    items.push({ kind: 'token', where: token.coin, usd: null, recoverableUsd: 0, recover: null, stops: false });
  }
  return items.sort((a, b) => (b.usd ?? 0) - (a.usd ?? 0));
}

/** The USD the share price leaves out (priced items only). */
export const outsideTotal = (items: readonly OutsideItem[]) => items.reduce((sum, item) => sum + (item.usd ?? 0), 0);

/** A listed market the vault holds something in that its walks do not read (OpenVault.reactivate brings it back). */
export type HiddenMarket = { asset: number; label: string };

/**
 * Listed markets of a strict vault that the Hyperliquid API shows a position or token balance in while the contract
 * does not count them: a main-dex perp outside the active set (an order that filled after the market was pruned), or
 * a listed token off the tracked list (a buy that filled after a prune, or tokens sent to the account). Only a hint:
 * the contract decides (`reactivate` reverts for a flat market or less than 10 USD of a token), so the page simulates
 * the call before offering it.
 */
export function hiddenMarketCandidates(input: {
  /** Listed markets (OpenVault.lists()[0]): perp ids, spot pairs as 10000 + spot index. */
  listed: readonly number[];
  /** Active perps (activeMarkets()[0]) and tracked spot pairs as 10000 + spot index. */
  active: readonly number[];
  markets: readonly { kind: string; asset: number; coin: string; label: string }[];
  /** Coins of the account's main-dex perp positions and of its token balances above zero. */
  positionCoins: readonly string[];
  tokenCoins: readonly string[];
}): HiddenMarket[] {
  const active = new Set(input.active);
  const positions = new Set(input.positionCoins);
  const tokens = new Set(input.tokenCoins);
  return input.listed.flatMap((asset) => {
    if (active.has(asset)) return [];
    const market = input.markets.find((m) => m.asset === asset);
    if (!market) return [];
    const held =
      market.kind === 'spot'
        ? tokens.has(market.label.split('/')[0])
        : isMainPerpAsset(asset) && positions.has(market.coin);
    return held ? [{ asset, label: market.label }] : [];
  });
}
