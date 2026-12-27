import type { Address } from 'viem';

import { hip3DexOf, type Market } from '@/lib/types/market';

/** USDC has 6 decimals on HyperCore's perp balances; OpenVault.moveDexUsdc takes the amount in these units. */
export const USDC_DECIMALS = 6;

/**
 * A typed USDC amount as Hyperliquid's exchange API takes it ("12.5": digits, one optional dot, no sign, no exponent;
 * the SDK's UnsignedDecimal), trimmed of leading and trailing zeros and cut to USDC's 6 decimals. Null when the
 * input is not a positive number.
 */
export function normalizeUsdcAmount(input: string): string | null {
  const raw = input.trim().replace(',', '.');
  if (!/^\d*\.?\d*$/.test(raw) || raw === '' || raw === '.') return null;
  const [whole = '', fraction = ''] = raw.split('.');
  const integer = whole.replace(/^0+(?=\d)/, '') || '0';
  const decimals = fraction.slice(0, USDC_DECIMALS).replace(/0+$/, '');
  if (integer === '0' && decimals === '') return null;
  return decimals ? `${integer}.${decimals}` : integer;
}

/** The normalized amount in 6-decimal units (what the vault contract takes), or null when it is not positive. */
export function usdcUnits(amount: string | null): bigint | null {
  if (amount === null) return null;
  const [whole, fraction = ''] = amount.split('.');
  return BigInt(whole) * 10n ** BigInt(USDC_DECIMALS) + BigInt(fraction.padEnd(USDC_DECIMALS, '0'));
}

/** The dex name Hyperliquid's API uses for a HIP-3 market ("xyz" of "xyz:COIN"); null on the main dex and spot. */
export const dexApiName = (market: Pick<Market, 'coin' | 'kind'>): string | null =>
  market.kind === 'perp' && market.coin.includes(':') ? market.coin.split(':')[0] : null;

/** USDC's token id as `sendAsset` names a token ("USDC:0x6d1e…"): spotMeta's token list, found by name. */
export function usdcToken(tokens: readonly { name: string; tokenId: `0x${string}` }[]): string | null {
  const usdc = tokens.find((token) => token.name === 'USDC');
  return usdc ? `USDC:${usdc.tokenId}` : null;
}

/** What `agentSendAsset` takes to move USDC between the account's main perp dex and one HIP-3 dex. */
export type AgentMoveParams = {
  destination: Address;
  sourceDex: string;
  destinationDex: string;
  token: string;
  amount: string;
};

/**
 * API vault: the agentSendAsset action that moves `amount` USDC between the main perp dex ("" to Hyperliquid) and the
 * HIP-3 dex `dex`, signed by the vault's API key (knowledge A4). The destination is the vault's own account: an API
 * wallet may only move money inside the account that registered it (A2).
 */
export function agentMoveParams(input: {
  vault: Address;
  dex: string;
  toDex: boolean;
  amount: string;
  token: string;
}): AgentMoveParams {
  return {
    destination: input.vault,
    sourceDex: input.toDex ? '' : input.dex,
    destinationDex: input.toDex ? input.dex : '',
    token: input.token,
    amount: input.amount,
  };
}

/** Public vault: the arguments of OpenVault.moveDexUsdc(dex, usd, toDex) for the market's dex. */
export function contractMoveArgs(market: Pick<Market, 'asset'>, units: bigint, toDex: boolean) {
  return [hip3DexOf(market.asset), units, toDex] as const;
}
