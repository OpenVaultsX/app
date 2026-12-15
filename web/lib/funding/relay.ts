import { zeroAddress, type Address } from 'viem';

/**
 * Relay (relay.link) bridges and swaps from most chains into HyperEVM mainnet. Deep link format from
 * docs.relay.link/references/api/api_guides/deep-linking: the destination chain is the path slug (Relay's name for
 * chain 999 is "hyperevm"), `toCurrency` the token on it and `toAddress` the recipient.
 */
const RELAY_HYPEREVM_URL = 'https://relay.link/bridge/hyperevm';

/** What Relay can deliver on HyperEVM for us: USDC (Circle native, as in HLConstants) for deposits, HYPE for gas. */
export const FUNDING_TOKENS = {
  usdc: '0xb88339CB7199b77E23DB6E890353E22632Ba630f',
  // The native token, as Relay addresses it.
  hype: zeroAddress,
} as const satisfies Record<string, Address>;

export type FundingToken = keyof typeof FUNDING_TOKENS;

export function relayFundingUrl(token: FundingToken, recipient?: Address): string {
  const params = new URLSearchParams({ toCurrency: FUNDING_TOKENS[token] });
  if (recipient) params.set('toAddress', recipient);
  return `${RELAY_HYPEREVM_URL}?${params}`;
}
