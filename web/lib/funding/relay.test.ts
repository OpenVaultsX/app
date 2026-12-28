import { describe, expect, it } from 'vitest';

import { FUNDING_TOKENS, relayFundingUrl } from './relay';

describe('relayFundingUrl', () => {
  it('opens the HyperEVM bridge with USDC and no recipient', () => {
    const url = new URL(relayFundingUrl('usdc'));
    expect(url.origin + url.pathname).toBe('https://relay.link/bridge/hyperevm');
    expect(url.searchParams.get('toCurrency')).toBe(FUNDING_TOKENS.usdc);
    expect(url.searchParams.has('toAddress')).toBe(false);
  });

  it('asks for native HYPE by the zero address', () => {
    const url = new URL(relayFundingUrl('hype'));
    expect(url.searchParams.get('toCurrency')).toBe('0x0000000000000000000000000000000000000000');
  });
});
