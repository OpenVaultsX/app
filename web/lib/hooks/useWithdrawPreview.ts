'use client';

import { useQuery } from '@tanstack/react-query';
import { decodeErrorResult, decodeEventLog, encodeFunctionData, type Address, type Hex } from 'viem';
import { usePublicClient } from 'wagmi';

import { chain } from '@/lib/config/network';
import { openVaultAbi } from '@/lib/contracts';

export type WithdrawPreview =
  /** `closeFee`: the fixed closing charge; `paidNow`: HyperEVM holds the USDC, so the withdrawal pays itself in its
   *  own transaction. */
  | { ok: true; assets: bigint; closedNotional: bigint; closeFee: bigint; paidNow: boolean }
  | { ok: false; error: string; args: readonly unknown[] }
  /** The node cannot simulate (no eth_simulateV1): the caller falls back to its own estimate. */
  | null;

type SimulatedCall = { status: Hex; logs: { topics: Hex[]; data: Hex }[]; error?: { data?: Hex; message?: string } };

/**
 * Runs withdraw(shares, 0, maxSlippageBps, markets) as the user against the latest chain state without sending
 * anything (eth_simulateV1). Returns what the contract would fix as the payout (the closing charge taken off), or
 * the error it would revert with.
 */
export function useWithdrawPreview(
  vault: Address,
  user: Address | undefined,
  shares: bigint,
  maxSlippageBps: number,
  markets: readonly number[],
  nextWithdrawalId: bigint | undefined,
) {
  const client = usePublicClient({ chainId: chain.id });

  return useQuery({
    queryKey: [
      'withdraw-preview',
      vault,
      user,
      shares.toString(),
      maxSlippageBps,
      markets.join(','),
      String(nextWithdrawalId),
    ],
    enabled: Boolean(client && user && shares > 0n && nextWithdrawalId !== undefined),
    staleTime: 5_000,
    refetchInterval: 10_000,
    retry: false,
    queryFn: async (): Promise<WithdrawPreview> => {
      let result: { calls: SimulatedCall[] }[];
      try {
        result = (await client!.request({
          method: 'eth_simulateV1' as never,
          params: [
            {
              blockStateCalls: [
                {
                  calls: [
                    {
                      from: user,
                      to: vault,
                      data: encodeFunctionData({
                        abi: openVaultAbi,
                        functionName: 'withdraw',
                        args: [shares, 0n, maxSlippageBps, markets],
                      }),
                    },
                  ],
                },
              ],
              validation: false,
            },
            // 'latest', not a block number: a node can serve an older state for an explicit number (seen on anvil).
            'latest',
          ] as never,
        })) as { calls: SimulatedCall[] }[];
      } catch {
        return null;
      }
      const call = result[0]?.calls[0];
      if (!call) return null;
      if (call.status !== '0x1') {
        try {
          const decoded = decodeErrorResult({ abi: openVaultAbi, data: call.error?.data ?? '0x' });
          return { ok: false, error: decoded.errorName, args: decoded.args ?? [] };
        } catch {
          return { ok: false, error: 'unknown', args: [call.error?.message ?? ''] };
        }
      }
      let assets = 0n;
      let closedNotional = 0n;
      let closeFee = 0n;
      let paidNow = false;
      for (const log of call.logs) {
        try {
          const event = decodeEventLog({ abi: openVaultAbi, topics: log.topics as [Hex], data: log.data }) as {
            eventName: string;
            args: Record<string, unknown>;
          };
          if (event.eventName === 'Withdrawn' && event.args.id === nextWithdrawalId) {
            assets = event.args.assets as bigint;
            closedNotional = event.args.closeNotional as bigint;
            closeFee = event.args.closeFee as bigint;
          }
          if (event.eventName === 'WithdrawalPaid' && event.args.id === nextWithdrawalId) paidNow = true;
        } catch {
          // Another contract's log (HyperCore system calls).
        }
      }
      return { ok: true, assets, closedNotional, closeFee, paidNow };
    },
  });
}
