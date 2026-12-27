import { createConfig, http } from 'wagmi';

import { chain, hyperEvmMainnet, hyperEvmTestnet, localDevnet } from './network';

const RPC_OPTIONS = { batch: { batchSize: 20, wait: 20 }, retryCount: 5, retryDelay: 400 } as const;

export const wagmiConfig = createConfig({
  // Only the site's network. Every read without its own chainId goes to wagmi's current chain, which follows the
  // wallet onto any configured chain (and comes back from localStorage): with the testnet and the devnet configured
  // too, a wallet left on one of them sent the vault page's reads there, and they came back empty (the withdraw
  // dialog showed nothing). A wallet on another network still shows as such (useAccount's chainId is the wallet's),
  // and switching to this chain works.
  chains: [chain],
  syncConnectedChain: false,
  // Wallets are found through EIP-6963 only (MetaMask, Phantom, Rabby... each announce themselves). A generic
  // window.ethereum connector made wallet-switcher extensions pop up on every page load during reconnect.
  connectors: [],
  // JSON-RPC batching (vault history reads a few hundred historical values at once) within the public HyperEVM RPC's
  // limits: at most 20 calls per batch, and answers of "rate limited" (-32005) are retried with a growing pause.
  transports: {
    [hyperEvmMainnet.id]: http(undefined, RPC_OPTIONS),
    [hyperEvmTestnet.id]: http(undefined, RPC_OPTIONS),
    [localDevnet.id]: http(undefined, { batch: true }),
  },
  ssr: true,
});

declare module 'wagmi' {
  interface Register {
    config: typeof wagmiConfig;
  }
}
