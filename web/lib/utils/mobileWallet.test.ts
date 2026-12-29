import { describe, expect, it } from 'vitest';

import { isMobileBrowser, metaMaskAppLink } from './mobileWallet';

const IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1';
const PIXEL =
  'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36';
const MAC_SAFARI =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15';
const WINDOWS_CHROME =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36';

describe('isMobileBrowser', () => {
  it('knows phones and an iPad that calls itself a Mac', () => {
    expect(isMobileBrowser({ userAgent: IPHONE, maxTouchPoints: 5 })).toBe(true);
    expect(isMobileBrowser({ userAgent: PIXEL, maxTouchPoints: 5 })).toBe(true);
    expect(isMobileBrowser({ userAgent: MAC_SAFARI, maxTouchPoints: 5 })).toBe(true);
  });

  it('leaves computers alone, a Windows laptop with a touch screen included', () => {
    expect(isMobileBrowser({ userAgent: MAC_SAFARI, maxTouchPoints: 0 })).toBe(false);
    expect(isMobileBrowser({ userAgent: WINDOWS_CHROME, maxTouchPoints: 10 })).toBe(false);
  });
});

describe('metaMaskAppLink', () => {
  it('keeps the page, its path and its query', () => {
    expect(metaMaskAppLink('https://openvaults.io/create')).toBe('https://link.metamask.io/dapp/openvaults.io/create');
    expect(
      metaMaskAppLink('https://openvaults.io/vault/0x8EC398B7B69E7F06C312D218CC4E19891dA0d498/studio?tab=trading'),
    ).toBe(
      'https://link.metamask.io/dapp/openvaults.io/vault/0x8EC398B7B69E7F06C312D218CC4E19891dA0d498/studio?tab=trading',
    );
  });
});
