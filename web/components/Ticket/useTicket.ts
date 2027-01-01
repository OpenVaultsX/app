'use client';

import { useEffect, useState } from 'react';
import { type Address } from 'viem';
import { useReadContract } from 'wagmi';

import { OpenVault } from '@/lib/contracts';
import { useVaultContract } from '@/lib/hooks/useVaultContract';
import { useWithdrawFlow } from '@/lib/hooks/useWithdrawFlow';
import { type Side } from '@/lib/types/vault';
import { sharesValue } from '@/lib/vaults/math';

/** The ticket's reads (the vault, the withdrawal flow, the two quote prices) and the side shown. */
export function useTicket(vault: Address, initialSide: Side) {
  const { details, position, user, error: readError } = useVaultContract(vault);
  const [side, setSide] = useState<Side>(initialSide);
  const flow = useWithdrawFlow(vault, details?.state.nextWithdrawalId, user);
  const quotes = useReadContract({
    address: vault,
    abi: OpenVault.quotePrices,
    functionName: 'quotePrices',
    query: { refetchInterval: 10_000 },
  });
  useEffect(() => setSide(initialSide), [initialSide]);
  const holding = details && position && details.sharePrice ? sharesValue(position.shares, details.sharePrice) : 0n;
  const [depositPrice, withdrawPrice] = quotes.data ?? [details?.sharePrice ?? 0n, details?.sharePrice ?? 0n];
  return { details, position, user, readError, side, setSide, flow, holding, depositPrice, withdrawPrice };
}
