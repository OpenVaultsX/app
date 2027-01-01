'use client';

import { useConfig, useReadContracts } from 'wagmi';
import type { Address } from 'viem';
import { useTranslations } from 'next-intl';

import { AGENT_WITHDRAW_MARKETS } from '@/lib/config/constants';
import { chain, deployment } from '@/lib/config/network';
import { FeeRouter, OpenVault } from '@/lib/contracts';
import { writeContract } from '@/lib/contracts/write';
import { useCoreAccount } from '@/lib/hooks/useCoreAccount';
import { useMarkets } from '@/lib/hooks/useMarkets';
import { useTx } from '@/lib/hooks/useTx';
import { useVaultList } from '@/lib/hooks/useVaultList';
import { sharesValue } from '@/lib/vaults/math';
import { closeMarketsFor } from '@/lib/vaults/quotes';

/** The platform's shares in every vault (non-zero only) and their total value. */
export function usePlatformShares() {
  const { vaults } = useVaultList();
  const router = deployment?.feeRouter;
  const balances = useReadContracts({
    contracts: vaults.map(
      (vault) =>
        ({
          address: vault.address,
          abi: OpenVault.balanceOf,
          functionName: 'balanceOf',
          args: [router as Address],
        }) as const,
    ),
    query: { enabled: Boolean(router) && vaults.length > 0, refetchInterval: 15_000 },
  });
  const rows = vaults
    .map((vault, i) => ({ vault, shares: (balances.data?.[i]?.result as bigint | undefined) ?? 0n }))
    .filter((row) => row.shares > 0n);
  const total = rows.reduce(
    (sum, row) => sum + (row.vault.sharePrice !== null ? sharesValue(row.shares, row.vault.sharePrice) : 0n),
    0n,
  );
  return { rows, total };
}

/** One vault's platform shares: their value and the FeeRouter owner's redemption. */
export function useShareRow(vault: Address, name: string, shares: bigint, price: bigint | null) {
  const t = useTranslations('Admin');
  const config = useConfig();
  const tx = useTx();
  const router = deployment?.feeRouter;
  const value = price !== null ? sharesValue(shares, price) : null;
  // An API vault's redemption lists the perps to close (the largest, sorted, at most the contract's cap); a public
  // vault closes its own markets and ignores the list.
  const core = useCoreAccount(vault);
  const marketList = useMarkets();
  const markets = closeMarketsFor(core.data, marketList.data ?? [], AGENT_WITHDRAW_MARKETS).markets;
  const redeem = () => {
    if (!router) return;
    void tx.run(
      () =>
        writeContract(config, {
          address: router,
          abi: FeeRouter.redeemVaultShares,
          functionName: 'redeemVaultShares',
          args: [vault, shares, 0n, markets],
          chainId: chain.id,
        }),
      { title: t('redeemTitle', { name }) },
    );
  };
  return { value, hasRouter: Boolean(router), redeem, pending: tx.pending, error: tx.error };
}
