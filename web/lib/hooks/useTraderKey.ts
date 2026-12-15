'use client';

import { useCallback } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { createWalletClient, custom, type Address, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { useBalance, useConfig, usePublicClient, useReadContracts } from 'wagmi';
import { sendTransaction, waitForTransactionReceipt } from 'wagmi/actions';

import { chain } from '@/lib/config/network';
import { openVaultAbi } from '@/lib/contracts';
import { useTermsAcceptance } from '@/lib/hooks/useTermsAcceptance';
import { useVaultActions } from '@/lib/hooks/useVaultActions';
import { createAgentKey, type AgentKey } from '@/lib/hyperliquid/agentKey';

export { ORDER_GAS, TRADER_GAS_HYPE, TRADER_TTL_S } from '@/lib/config/constants';
import { ORDER_GAS, TRADER_GAS_HYPE, TRADER_TTL_S } from '@/lib/config/constants';

const storageKey = (vault: Address) => `hypervaults:trader:${chain.id}:${vault.toLowerCase()}`;

function loadKey(vault: Address): AgentKey | null {
  try {
    const privateKey = localStorage.getItem(storageKey(vault)) as Hex | null;
    return privateKey ? { privateKey, address: privateKeyToAccount(privateKey).address } : null;
  } catch {
    return null;
  }
}

/**
 * Strict mode's trading key: generated in this browser, allowed by the vault (setTrader) to place and cancel orders and
 * move USDC between perp and spot, and nothing else. With it orders go without a wallet prompt; it pays its own gas in
 * HYPE, sent to it with "Enable trading". No server: the key signs here and the transaction goes to the RPC.
 */
export function useTraderKey(vault: Address, enabled: boolean) {
  const config = useConfig();
  const client = usePublicClient({ chainId: chain.id });
  const actions = useVaultActions(vault);
  // Each action below writes; a declined Terms signature throws TermsDeclinedError, which callers ignore.
  const { requireAccepted } = useTermsAcceptance();
  const queryClient = useQueryClient();
  // One key per vault for every component on the page (the terminal's bar, the order form, cancels).
  const keyQuery = useQuery({
    queryKey: ['trader-key', chain.id, vault.toLowerCase()],
    enabled,
    staleTime: Infinity,
    queryFn: () => loadKey(vault),
  });
  const key = keyQuery.data ?? null;

  const reads = useReadContracts({
    contracts: [
      { address: vault, abi: openVaultAbi, functionName: 'trader' },
      { address: vault, abi: openVaultAbi, functionName: 'traderExpiry' },
    ],
    query: { enabled, refetchInterval: 30_000 },
  });
  const onChain = reads.data?.[0]?.result as Address | undefined;
  const expiry = Number((reads.data?.[1]?.result as bigint | undefined) ?? 0n);
  const balance = useBalance({ address: key?.address, chainId: chain.id, query: { enabled: enabled && !!key } });
  // Expiry is checked against the chain's clock, which can differ from this browser's (the demo chain runs ahead).
  const chainNow = useQuery({
    queryKey: ['chain-time', chain.id],
    enabled,
    refetchInterval: 30_000,
    queryFn: async () => Number((await client!.getBlock()).timestamp),
  });
  const gasPrice = useQuery({
    queryKey: ['gas-price', chain.id],
    enabled,
    refetchInterval: 60_000,
    queryFn: () => client!.getGasPrice(),
  });

  const now = chainNow.data ?? Math.floor(Date.now() / 1000);
  const active = !!key && !!onChain && onChain.toLowerCase() === key.address.toLowerCase() && expiry > now;
  /** HYPE (wei) one order costs at today's gas price, and how many the key can still pay for. */
  const orderCost = gasPrice.data !== undefined ? ORDER_GAS * gasPrice.data : null;
  const ordersLeft = orderCost && balance.data ? Number(balance.data.value / orderCost) : null;

  /**
   * One transaction: a new key for this browser, allowed for TRADER_TTL_S, with HYPE for its gas. Returns the key once
   * the vault accepted it, or null if the wallet refused.
   */
  const enable = useCallback(async (): Promise<AgentKey | null> => {
    await requireAccepted();
    const next = createAgentKey();
    const chainTime = (await client!.getBlock()).timestamp;
    const receipt = await actions.setTrader(next.address, chainTime + BigInt(TRADER_TTL_S), TRADER_GAS_HYPE);
    if (!receipt) return null;
    localStorage.setItem(storageKey(vault), next.privateKey);
    queryClient.setQueryData(['trader-key', chain.id, vault.toLowerCase()], next);
    await reads.refetch();
    return next;
  }, [actions, client, queryClient, reads, vault, requireAccepted]);

  const disable = useCallback(async () => {
    await requireAccepted();
    const receipt = await actions.setTrader('0x0000000000000000000000000000000000000000', 0n, 0n);
    await reads.refetch();
    return Boolean(receipt);
  }, [actions, reads, requireAccepted]);

  const topUp = useCallback(async () => {
    if (!key) return;
    await requireAccepted();
    const hash = await sendTransaction(config, { to: key.address, value: TRADER_GAS_HYPE, chainId: chain.id });
    await waitForTransactionReceipt(config, { hash, chainId: chain.id });
    await balance.refetch();
  }, [balance, config, key, requireAccepted]);

  /** Sends a vault call signed by `signer` (default: this browser's key), no wallet prompt; throws on a revert. */
  const send = useCallback(
    async (
      functionName: 'placeOrder' | 'cancelOrder' | 'moveDexUsdc',
      args: readonly unknown[],
      signer: AgentKey | null = key,
    ) => {
      if (!signer || !client) throw new Error('No trading key');
      await requireAccepted();
      const wallet = createWalletClient({
        account: privateKeyToAccount(signer.privateKey),
        chain,
        transport: custom({ request: client.request }),
      });
      const request = { address: vault, abi: openVaultAbi, functionName, args, account: wallet.account } as never;
      const gas = await client.estimateContractGas(request);
      const hash = await wallet.writeContract({ ...(request as object), gas: (gas * 13n) / 10n } as never);
      const receipt = await client.waitForTransactionReceipt({ hash });
      if (receipt.status !== 'success') throw new Error('The order transaction reverted');
      await balance.refetch();
      return receipt;
    },
    [balance, client, key, vault, requireAccepted],
  );

  return {
    key,
    active,
    expiry,
    balance: balance.data?.value ?? null,
    orderCost,
    ordersLeft,
    enable,
    disable,
    topUp,
    send,
  };
}

export type TraderKey = ReturnType<typeof useTraderKey>;
