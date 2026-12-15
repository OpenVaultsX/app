import { createConfig, http } from 'wagmi';

import { chain, hyperEvmMainnet, hyperEvmTestnet, localDevnet } from './network';

const others = [hyperEvmMainnet, hyperEvmTestnet, localDevnet].filter((c) => c.id !== chain.id);

export const wagmiConfig = createConfig({
  // The configured network comes first so it is the default; the others are only there to be switched away from.
  chains: [chain, ...others],
  // Wallets are found through EIP-6963 only (MetaMask, Phantom, Rabby... each announce themselves). A generic
  // window.ethereum connector made wallet-switcher extensions pop up on every page load during reconnect.
  connectors: [],
  // JSON-RPC batching: vault history reads a few hundred historical values at once.
  transports: {
    [hyperEvmMainnet.id]: http(undefined, { batch: true }),
    [hyperEvmTestnet.id]: http(undefined, { batch: true }),
    [localDevnet.id]: http(undefined, { batch: true }),
  },
  ssr: true,
});

declare module 'wagmi' {
  interface Register {
    config: typeof wagmiConfig;
  }
}
