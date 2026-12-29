import { getContractAddress, type Address } from 'viem';
import { useTransactionCount } from 'wagmi';

import { chain, deployment } from '@/lib/config/network';

/**
 * The address the next vault will have: the factory makes each one with CREATE (Clones.clone), so its own nonce decides
 * it. It gives the card on the create form the art the vault will have. Someone who creates a vault first takes the
 * address; the page after the creation shows the real one.
 */
export function useNextVault(): Address | undefined {
  const factory = deployment?.factory;
  const nonce = useTransactionCount({
    address: factory,
    chainId: chain.id,
    query: { enabled: Boolean(factory), staleTime: 60_000 },
  });
  return factory && nonce.data !== undefined
    ? getContractAddress({ from: factory, nonce: BigInt(nonce.data) })
    : undefined;
}
