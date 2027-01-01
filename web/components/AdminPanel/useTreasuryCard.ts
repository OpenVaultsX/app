'use client';

import { formatEther, zeroAddress, type Abi, type Address } from 'viem';
import { useBalance, useReadContract } from 'wagmi';

import { chain, deployment, usdcAddress } from '@/lib/config/network';
import { erc20Abi, feeRouterAbi } from '@/lib/contracts';

import type { Send } from './admin';

/** The FeeRouter's HYPE and USDC balances and the owner's withdrawals from it. */
export function useTreasuryCard(send: Send) {
  const feeRouter = deployment?.feeRouter;
  const routerHype = useBalance({ address: feeRouter, chainId: chain.id });
  const routerUsdc = useReadContract({
    address: usdcAddress,
    abi: erc20Abi,
    functionName: 'balanceOf',
    args: [feeRouter ?? zeroAddress],
  });

  return {
    feeRouter,
    hype: routerHype.data ? formatEther(routerHype.data.value) : null,
    usdc: (routerUsdc.data as bigint | undefined) ?? 0n,
    withdrawHype: (to: Address, amount: bigint) => send(feeRouter, feeRouterAbi as Abi, 'withdrawHype', [to, amount]),
    withdrawUsdc: (to: Address, amount: bigint) =>
      send(feeRouter, feeRouterAbi as Abi, 'withdraw', [usdcAddress, to, amount]),
  };
}
