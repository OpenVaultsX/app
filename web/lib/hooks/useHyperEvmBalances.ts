'use client';

import { zeroAddress } from 'viem';
import { useAccount, useBalance, useReadContract } from 'wagmi';

import { chain, usdcAddress } from '@/lib/config/network';
import { erc20Abi } from '@/lib/contracts';

/** The connected wallet's USDC (6 decimals) and HYPE (18 decimals) on HyperEVM; undefined until loaded. */
export function useHyperEvmBalances() {
  const { address } = useAccount();
  const usdc = useReadContract({
    address: usdcAddress,
    abi: erc20Abi,
    functionName: 'balanceOf',
    args: [address ?? zeroAddress],
    chainId: chain.id,
    query: { enabled: Boolean(address), refetchInterval: 10_000 },
  });
  const hype = useBalance({ address, chainId: chain.id, query: { refetchInterval: 10_000 } });
  return { address, usdc: usdc.data as bigint | undefined, hype: hype.data?.value };
}
