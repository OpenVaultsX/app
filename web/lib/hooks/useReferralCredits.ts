'use client';

import { useQuery } from '@tanstack/react-query';
import type { Address, PublicClient } from 'viem';
import { usePublicClient } from 'wagmi';

import { chain, deployment } from '@/lib/config/network';
import { OpenVault, ReferralRouter, VaultFactory } from '@/lib/contracts';

/** Which platform fee a credit came from (ReferralRouter's FeeKind), plus performance-fee shares paid by a vault. */
export type CreditKind = 'creation' | 'entry' | 'performance' | 'shares';
const KINDS: CreditKind[] = ['creation', 'entry', 'performance'];

export type ReferralCredit = {
  vault: Address;
  kind: CreditKind;
  /** USDC (6 decimals), HYPE (18) or vault shares (18). */
  token: 'USDC' | 'HYPE' | 'shares';
  amount: bigint;
  count: number;
};

/**
 * Everything `referrer` was credited, summed per vault, fee kind and token: the router's `Credited` events (USDC and
 * HYPE, claimable on /referrals) and the vaults' `ReferralSharesPaid` (vault shares, redeemed on the vault's page).
 * One eth_getLogs per event over the deployment's life; a public RPC that refuses the range leaves the table empty.
 */
export function useReferralCredits(referrer: Address | undefined) {
  const client = usePublicClient({ chainId: chain.id });
  return useQuery({
    queryKey: ['referral-credits', referrer] as const,
    enabled: Boolean(client && referrer && deployment?.referralRouter && deployment?.factory),
    staleTime: 60_000,
    retry: 1,
    queryFn: () => readCredits(client as PublicClient, referrer as Address),
  });
}

async function readCredits(client: PublicClient, referrer: Address): Promise<ReferralCredit[]> {
  const fromBlock = BigInt(deployment!.startBlock ?? 0);
  const router = deployment!.referralRouter!;
  const [credited, vaults] = await Promise.all([
    client.getContractEvents({
      address: router,
      abi: ReferralRouter.Credited,
      eventName: 'Credited',
      args: { referrer },
      fromBlock,
    }),
    client.readContract({ address: deployment!.factory, abi: VaultFactory.vaults, functionName: 'vaults' }),
  ]);
  const shares = vaults.length
    ? await client.getContractEvents({
        address: [...vaults],
        abi: OpenVault.ReferralSharesPaid,
        eventName: 'ReferralSharesPaid',
        args: { referrer },
        fromBlock,
      })
    : [];
  const rows = new Map<string, ReferralCredit>();
  const add = (vault: Address, kind: CreditKind, token: ReferralCredit['token'], amount: bigint) => {
    const id = `${vault}:${kind}:${token}`;
    const row = rows.get(id) ?? { vault, kind, token, amount: 0n, count: 0 };
    row.amount += amount;
    row.count++;
    rows.set(id, row);
  };
  for (const event of credited) {
    const { vault, kind, token, amount } = event.args;
    if (!vault || kind === undefined || !token || amount === undefined) continue;
    add(
      vault,
      KINDS[kind] ?? 'entry',
      token === '0x0000000000000000000000000000000000000000' ? 'HYPE' : 'USDC',
      amount,
    );
  }
  for (const event of shares) {
    if (event.args.shares !== undefined) add(event.address, 'shares', 'shares', event.args.shares);
  }
  return [...rows.values()].sort((a, b) =>
    a.vault === b.vault ? a.kind.localeCompare(b.kind) : a.vault < b.vault ? -1 : 1,
  );
}
