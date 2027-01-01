import { defineChain, type Address, type Chain } from 'viem';

import { deployments } from '@/lib/contracts/generated/deployments';

export const hyperEvmMainnet = defineChain({
  id: 999,
  name: 'HyperEVM',
  nativeCurrency: { name: 'HYPE', symbol: 'HYPE', decimals: 18 },
  rpcUrls: { default: { http: ['https://rpc.hyperliquid.xyz/evm'] } },
  blockExplorers: { default: { name: 'Hyperliquid Explorer', url: 'https://app.hyperliquid.xyz/explorer' } },
  // Multicall3 at its canonical address (deployed on both HyperEVM networks): wagmi folds a component's reads into one
  // eth_call, which keeps the site under the public RPC's rate limit.
  contracts: { multicall3: { address: '0xcA11bde05977b3631167028862bE2a173976CA11' } },
});

export const hyperEvmTestnet = defineChain({
  id: 998,
  name: 'HyperEVM Testnet',
  nativeCurrency: { name: 'HYPE', symbol: 'HYPE', decimals: 18 },
  rpcUrls: { default: { http: ['https://rpc.hyperliquid-testnet.xyz/evm'] } },
  blockExplorers: {
    default: { name: 'Hyperliquid Explorer', url: 'https://app.hyperliquid-testnet.xyz/explorer' },
  },
  contracts: { multicall3: { address: '0xcA11bde05977b3631167028862bE2a173976CA11' } },
  testnet: true,
});

/** Local anvil devnet with a simulated HyperCore (scripts/devnet.sh). Uses mainnet constants and market data. */
export const localDevnet = defineChain({
  id: 31337,
  name: 'Local devnet',
  nativeCurrency: { name: 'HYPE', symbol: 'HYPE', decimals: 18 },
  // On the hosted demo the devnet sits behind the site's /rpc proxy.
  rpcUrls: { default: { http: [process.env.NEXT_PUBLIC_LOCAL_RPC_URL || 'http://127.0.0.1:8545'] } },
  // scripts/devnet.sh copies Multicall3 to the same address as on HyperEVM.
  contracts: { multicall3: { address: '0xcA11bde05977b3631167028862bE2a173976CA11' } },
  testnet: true,
});

export type Network = 'mainnet' | 'testnet' | 'local';

/** USDC on HyperEVM (Circle native), as in hyper-evm-lib HLConstants. The devnet uses the mainnet address. */
const USDC: Record<Network, Address> = {
  mainnet: '0xb88339CB7199b77E23DB6E890353E22632Ba630f',
  testnet: '0x2B3370eE501B4a559b57D449569354196457D8Ab',
  local: '0xb88339CB7199b77E23DB6E890353E22632Ba630f',
};

const CHAINS = { mainnet: hyperEvmMainnet, testnet: hyperEvmTestnet, local: localDevnet } as const;

export const network: Network = (['mainnet', 'testnet', 'local'] as const).includes(
  process.env.NEXT_PUBLIC_NETWORK as Network,
)
  ? (process.env.NEXT_PUBLIC_NETWORK as Network)
  : 'mainnet';
// Typed as any chain, not the union of the three: wagmi's types carry the chain through every hook and call, and a
// union of literal chains multiplies that work.
export const chain: Chain = CHAINS[network];
export const isLocal = network === 'local';
/** Hyperliquid API network: the devnet reads mainnet market data. */
export const isTestnet = network === 'testnet';
export const usdcAddress = USDC[network];
export const deployment = deployments[chain.id];

/** One VaultFactory the site reads: the current platform's, or an earlier platform's whose vaults stay listed. */
export type Factory = {
  address: Address;
  /** Block the platform was deployed in: where its event logs start. */
  startBlock: number;
  feeRouter: Address;
  /** Legacy VaultProfiles store of this factory (earlier platforms only), read for a vault with nothing in the registry yet. */
  vaultProfiles: Address | undefined;
  /** The factory vaults are created on now; the others are paused and only read. */
  current: boolean;
};

/**
 * Every factory of this chain, the current one first (contracts/deployments/<chainId>.json and its `previous`). The
 * vaults of each stay listed and work for what their implementation supports: what an earlier platform's vaults do
 * not have is read from the vault itself (lib/vaults/features), never from this list.
 */
export const factories: readonly Factory[] = deployment
  ? [
      {
        address: deployment.factory,
        startBlock: deployment.startBlock,
        feeRouter: deployment.feeRouter,
        vaultProfiles: deployment.vaultProfiles,
        current: true,
      },
      ...(deployment.previous ?? []).map((p) => ({
        address: p.factory,
        startBlock: p.startBlock,
        feeRouter: p.feeRouter,
        vaultProfiles: p.vaultProfiles,
        current: false,
      })),
    ]
  : [];

/** The factory at `address` (any case), if the site reads it. */
export const factoryAt = (address: string | undefined): Factory | undefined =>
  address ? factories.find((f) => f.address.toLowerCase() === address.toLowerCase()) : undefined;
/** The block explorer's page of an address or a transaction; null on a network without an explorer. */
export const explorerUrl = (kind: 'address' | 'tx', id: string): string | null => {
  const base = chain.blockExplorers?.default.url;
  return base ? `${base}/${kind}/${id}` : null;
};
/** Share holders that are not depositors: a FeeRouter (each platform's) holds the platform's part of performance fees. */
export const feeHolders: readonly Address[] = [...new Set(factories.map((f) => f.feeRouter))];

/** Perps the devnet simulates: scripts/devnet.sh writes them into the deployment. */
export const LOCAL_MARKETS: readonly string[] = deployment?.localMarkets ?? ['BTC', 'ETH', 'SOL', 'HYPE'];
/** Spot pairs (spot index, mainnet ids) the devnet simulates and the factory allows: scripts/devnet.sh. */
export const LOCAL_SPOTS: readonly number[] = deployment?.localSpots ?? [];

/**
 * Platform referral code (created on app.hyperliquid.xyz/referrals). The vault's API key applies it right after the
 * vault is created: the platform then earns part of the vault's trading fees and the vault pays 4% less. HyperEVM
 * contracts cannot set a referrer (no CoreWriter action), so this lives in the app. Empty disables it.
 */
export const referralCode = process.env.NEXT_PUBLIC_REFERRAL_CODE?.trim() ?? '';

/** Builder fee the terminal attaches to orders, in tenths of a basis point. 0 disables it. */
export const builderFee = Number(process.env.NEXT_PUBLIC_BUILDER_FEE ?? 0);

export const hyperliquidAppUrl = isTestnet ? 'https://app.hyperliquid-testnet.xyz' : 'https://app.hyperliquid.xyz';

/** Public repository with the contracts and their tests, linked from the how-it-works page. Empty hides the link. */
export const contractsRepoUrl = process.env.NEXT_PUBLIC_CONTRACTS_REPO?.trim() ?? '';

/** The commit this build was made from; the GitHub link opens the source at it. Empty: the repository's default branch. */
export const buildCommit = process.env.NEXT_PUBLIC_BUILD_COMMIT?.trim() ?? '';

/**
 * A file in the repository at the commit this build comes from (`main` when the build does not know it), or null
 * without a repository. `path` is from the repository root, e.g. `contracts/src/VaultFactory.sol`.
 */
export const repoFileUrl = (path: string, line?: number): string | null =>
  contractsRepoUrl
    ? `${contractsRepoUrl.replace(/\/$/, '')}/blob/${buildCommit || 'main'}/${path}${line ? `#L${line}` : ''}`
    : null;

/** The public docs (GitBook). The header's Docs link opens it; empty keeps the site's own /docs page. */
export const docsUrl = process.env.NEXT_PUBLIC_DOCS_URL?.trim() ?? '';
