import { describe, expect, it } from 'vitest';

import { walletsToOffer } from './useConnectButton';

const wallet = (id: string, name: string) => ({ id, name });

describe('walletsToOffer', () => {
  it('offers the wallets that announce themselves, once each, and not the generic injected one', () => {
    const offered = walletsToOffer([
      wallet('injected', 'Injected'),
      wallet('io.metamask', 'MetaMask'),
      wallet('app.phantom', 'Phantom'),
      wallet('io.metamask.2', 'MetaMask'),
    ]);
    expect(offered.map((c) => c.id)).toEqual(['io.metamask', 'app.phantom']);
  });

  it('falls back to the injected connector when no wallet announces itself', () => {
    expect(walletsToOffer([wallet('injected', 'Injected')]).map((c) => c.id)).toEqual(['injected']);
  });
});
