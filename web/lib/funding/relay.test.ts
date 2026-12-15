import { describe, expect, it } from 'vitest';

import { FUNDING_TOKENS, relayFundingUrl } from './relay';

const wallet = '0x03508bB71268BBA25ECaCC8F620e01866650532c';

describe('relayFundingUrl', () => {
  it('opens the HyperEVM bridge with USDC and the wallet as recipient', () => {
    const url = new URL(relayFundingUrl('usdc', wallet));
    expect(url.origin + url.pathname).toBe('https://relay.link/bridge/hyperevm');
    expect(url.searchParams.get('toCurrency')).toBe(FUNDING_TOKENS.usdc);
    expect(url.searchParams.get('toAddress')).toBe(wallet);
  });

  it('asks for native HYPE by the zero address', () => {
    const url = new URL(relayFundingUrl('hype', wallet));
    expect(url.searchParams.get('toCurrency')).toBe('0x0000000000000000000000000000000000000000');
  });

  it('leaves the recipient to Relay without a wallet', () => {
    expect(new URL(relayFundingUrl('usdc')).searchParams.has('toAddress')).toBe(false);
  });
});
