'use client';

import { useCallback, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { BaseError, encodeFunctionData, type Address, type Hash, type Hex } from 'viem';
import { usePublicClient } from 'wagmi';

import { chain, deployment } from '@/lib/config/network';
import { localCoreAbi } from '@/lib/contracts';
import { agentAccount, loadAgentAddress } from '@/lib/hyperliquid/agentKey';
import { useTermsAcceptance } from '@/lib/hooks/useTermsAcceptance';

/** anvil's account #0 is unlocked on the devnet: the devnet delivers the signed order itself, as the exchange API would. */
const DEVNET_RELAYER: Address = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';

export type LocalOrder = {
  asset: number;
  isBuy: boolean;
  limitPx: bigint;
  sz: bigint;
  reduceOnly: boolean;
  /** 1 Alo (post only), 2 Gtc, 3 Ioc, as in CoreWriter orders. */
  tif: number;
  builder: Address;
  /** Tenths of a basis point. */
  builderFee: bigint;
};

/**
 * Devnet only. On Hyperliquid the API key signs an order and the exchange API takes it: no wallet involved. Locally
 * there is no exchange API, so the key signs the same order fields and the devnet itself delivers them to the
 * simulated HyperCore, which checks the signature against the API wallet the vault registered. Like on Hyperliquid,
 * trading never asks the user's wallet to confirm anything. The key is read from storage at signing time only.
 */
export function useLocalAgentOrder(vault: Address) {
  const client = usePublicClient({ chainId: chain.id });
  const queryClient = useQueryClient();
  const t = useTranslations('Tx');
  const { requireAccepted } = useTermsAcceptance();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /** Signs `digest` with the API key and has the devnet deliver the call, surfacing the simulator's revert reason. */
  const relay = useCallback(
    async (digest: Hex, call: (signature: Hex) => { functionName: string; args: readonly unknown[] }) => {
      const core = deployment?.localCore;
      if (!core || !client) throw new Error(t('localCoreMissing'));
      const address = loadAgentAddress(vault);
      if (!address) throw new Error(t('noKey'));
      await requireAccepted();
      setPending(true);
      setError(null);
      try {
        const signature = await agentAccount(vault, address).signMessage({ message: { raw: digest } });
        const { functionName, args } = call(signature);
        const request = { address: core, abi: localCoreAbi, functionName, args, account: DEVNET_RELAYER } as never;
        await client.simulateContract(request);
        const hash = (await client.request({
          method: 'eth_sendTransaction' as never,
          params: [
            {
              from: DEVNET_RELAYER,
              to: core,
              data: encodeFunctionData({ abi: localCoreAbi, functionName, args } as never),
            },
          ] as never,
        })) as Hash;
        const receipt = await client.waitForTransactionReceipt({ hash });
        if (receipt.status !== 'success') throw new Error(t('simulatedRejected'));
        await queryClient.invalidateQueries();
        return receipt;
      } catch (cause) {
        const message = (
          cause instanceof BaseError ? cause.shortMessage : cause instanceof Error ? cause.message : t('failed')
        ).replace(/^.*LocalCore: /, '');
        setError(message);
        throw new Error(message);
      } finally {
        setPending(false);
      }
    },
    [client, queryClient, t, requireAccepted, vault],
  );

  const digestOf = async (functionName: string, args: readonly unknown[]) =>
    (await client!.readContract({
      address: deployment!.localCore!,
      abi: localCoreAbi,
      functionName,
      args,
    } as never)) as Hex;

  /** An order as the Hyperliquid API takes it: rests if a limit does not cross (Gtc), fills when it does. */
  const place = useCallback(
    async (order: LocalOrder) => {
      const tuple = { account: vault, ...order, nonce: BigInt(Date.now()) };
      const digest = await digestOf('agentOrderDigest', [tuple]);
      return relay(digest, (signature) => ({ functionName: 'placeAgentOrderV2', args: [tuple, signature] }));
    },
    [relay, vault, client],
  );

  const cancel = useCallback(
    async (oid: number) => {
      const nonce = BigInt(Date.now());
      const digest = await digestOf('cancelDigest', [vault, BigInt(oid), nonce]);
      return relay(digest, (signature) => ({
        functionName: 'cancelAgentOrder',
        args: [vault, BigInt(oid), nonce, signature],
      }));
    },
    [relay, vault, client],
  );

  /** updateLeverage (cross) for `asset`, signed by the API key like on Hyperliquid. */
  const setLeverage = useCallback(
    async (asset: number, leverage: number) => {
      const nonce = BigInt(Date.now());
      const digest = await digestOf('leverageDigest', [vault, asset, leverage, nonce]);
      return relay(digest, (signature) => ({
        functionName: 'updateAgentLeverage',
        args: [vault, asset, leverage, nonce, signature],
      }));
    },
    [relay, vault, client],
  );

  return { pending, error, place, cancel, setLeverage };
}
