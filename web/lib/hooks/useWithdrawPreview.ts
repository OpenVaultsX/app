'use client';

import { useQuery } from '@tanstack/react-query';
import { decodeErrorResult, decodeEventLog, encodeFunctionData, type Address, type Hex } from 'viem';
import { usePublicClient } from 'wagmi';

import { chain } from '@/lib/config/network';
import { openVaultAbi } from '@/lib/contracts';

export type WithdrawPreview =
  /** `assets` and `fee`: what the call's own payment of the request gives and the platform's close fee on it;
   *  `paidNow`: the request is paid whole in the call (HyperEVM held the USDC); `round`: the call sends a closing
   *  round (`ClosingRound`), so what waits pays the round fee when paid (`lastRoundBlock >= requestedBlock`). */
  | { ok: true; assets: bigint; fee: bigint; paidNow: boolean; round: boolean }
  | { ok: false; error: string; args: readonly unknown[] }
  /** The node cannot simulate (no eth_simulateV1): the caller falls back to its own estimate. */
  | null;

type SimulatedCall = { status: Hex; logs: { topics: Hex[]; data: Hex }[]; error?: { data?: Hex; message?: string } };

/**
 * Runs withdraw(shares, 0, markets) as the user against the latest chain state without sending anything
 * (eth_simulateV1). Returns what the call itself pays the request (its fees taken off) and whether it sends a closing
 * round, or the error it would revert with.
 */
export function useWithdrawPreview(
  vault: Address,
  user: Address | undefined,
  shares: bigint,
  markets: readonly number[],
  nextWithdrawalId: bigint | undefined,
) {
  const client = usePublicClient({ chainId: chain.id });

  return useQuery({
    queryKey: ['withdraw-preview', vault, user, shares.toString(), markets.join(','), String(nextWithdrawalId)],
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
                        args: [shares, 0n, markets],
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
      // What the call's own payment of this request gives (`WithdrawalPaid`), when it pays it whole at once.
      let assets = 0n;
      let fee = 0n;
      let paidNow = false;
      let round = false;
      for (const log of call.logs) {
        try {
          const event = decodeEventLog({ abi: openVaultAbi, topics: log.topics as [Hex], data: log.data }) as {
            eventName: string;
            args: Record<string, unknown>;
          };
          if (event.eventName === 'ClosingRound') round = true;
          if (event.eventName === 'WithdrawalPaid' && event.args.id === nextWithdrawalId) {
            assets += event.args.assets as bigint;
            fee += event.args.fee as bigint;
            paidNow = event.args.done as boolean;
          }
        } catch {
          // Another contract's log (HyperCore system calls).
        }
      }
      return { ok: true, assets, fee, paidNow, round };
    },
  });
}
