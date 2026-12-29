'use client';

import { useQuery } from '@tanstack/react-query';
import { ExchangeClient, HttpTransport } from '@nktkas/hyperliquid';
import type { Address } from 'viem';
import { useConfig, type Config } from 'wagmi';
import { getPublicClient, signTypedData } from 'wagmi/actions';

import { chain, isLocal, isTestnet } from '@/lib/config/network';
import { getInfoClient } from '@/lib/hyperliquid/clients';

/**
 * HyperEVM mines a wallet's transactions in small blocks (3M gas, every second) unless the wallet asked Hyperliquid
 * for big blocks (30M gas, about one a minute) with the `evmUserModify` action (knowledge W9, B1). This reads which
 * one a wallet is on (`eth_usingBigBlocks`, knowledge B2) and lets the wallet switch, signing the action itself.
 * The devnet's RPC has no such method and its blocks hold everything, so there the answer is undefined and nothing
 * is ever switched.
 */

export const bigBlocksKey = (address: Address | undefined) => ['big-blocks', chain.id, address?.toLowerCase()];

/** Whether `address` sends its HyperEVM transactions to big blocks. */
export async function readBigBlocks(config: Config, address: Address): Promise<boolean> {
  const client = getPublicClient(config, { chainId: chain.id });
  if (!client) throw new Error('No RPC client');
  const result = await client.request({ method: 'eth_usingBigBlocks', params: [address] } as never);
  return result === true;
}

/**
 * The wallet's block type, polled every 3 s while `watch` (a flow waiting for the switch to land), otherwise read
 * once a minute. Disabled without an address and on the devnet.
 */
export function useBigBlocks(address: Address | undefined, watch = false) {
  const config = useConfig();
  return useQuery({
    queryKey: bigBlocksKey(address),
    enabled: Boolean(address) && !isLocal,
    refetchInterval: watch ? 3_000 : 60_000,
    queryFn: () => readBigBlocks(config, address as Address),
  });
}

/** Thrown when the wallet has no HyperCore account yet: Hyperliquid takes signed actions only from accounts that
 *  exist, and an account comes into being with its first credit (knowledge X3, B3). */
export class NoCoreAccountError extends Error {
  constructor() {
    super('No Hyperliquid account for this wallet');
    this.name = 'NoCoreAccountError';
  }
}

export const isNoCoreAccount = (cause: unknown): cause is NoCoreAccountError => cause instanceof NoCoreAccountError;

/** Thrown when Hyperliquid accepted the action but the RPC still showed the old block type after the wait. */
export class BigBlocksSlowError extends Error {
  constructor() {
    super('The RPC does not show the switch yet');
    this.name = 'BigBlocksSlowError';
  }
}

export const isBigBlocksSlow = (cause: unknown): cause is BigBlocksSlowError => cause instanceof BigBlocksSlowError;

/** Thrown when the wallet refuses to sign for a chain it is not on. Hyperliquid's actions are signed for chain 1337,
 *  and MetaMask and Rabby sign typed data only for the network they are on. */
export class BigBlocksRefusedError extends Error {
  constructor() {
    super('This wallet does not sign for another chain');
    this.name = 'BigBlocksRefusedError';
  }
}

export const isBigBlocksRefused = (cause: unknown): cause is BigBlocksRefusedError =>
  cause instanceof BigBlocksRefusedError;

/** How long to wait for the RPC to show the switch after Hyperliquid accepted the action. */
const SWITCH_TIMEOUT_MS = 60_000;
const SWITCH_POLL_MS = 1_500;

/**
 * Switches the connected wallet to big blocks (or back): the wallet signs Hyperliquid's `evmUserModify` L1 action
 * itself, in the browser (knowledge A10: the official frontend signs such actions with the account), then this waits
 * until `eth_usingBigBlocks` agrees. Checks first that the wallet is a HyperCore account (`preTransferCheck`, knowledge
 * B3): otherwise Hyperliquid refuses the action, and the user is told what to do instead of seeing a raw error.
 */
export async function setBigBlocks(config: Config, address: Address, usingBigBlocks: boolean): Promise<void> {
  if (isLocal) return;
  const { userExists } = await getInfoClient().preTransferCheck({ user: address, source: address });
  if (!userExists) throw new NoCoreAccountError();
  // What the wallet itself said: the SDK reports every refusal as one error of its own.
  let refusal: unknown = null;
  // The SDK's "viem local account" shape: an address and signTypedData, here answered by the connected wallet.
  const wallet = {
    address,
    signTypedData: (params: {
      domain: { name: string; version: string; chainId: number; verifyingContract: Address };
      types: Record<string, readonly { name: string; type: string }[]>;
      primaryType: string;
      message: Record<string, unknown>;
    }) =>
      signTypedData(config, { ...params, account: address } as never).catch((cause: unknown) => {
        refusal = cause;
        throw cause;
      }),
  };
  const exchange = new ExchangeClient({ transport: new HttpTransport({ isTestnet }), wallet });
  await exchange.evmUserModify({ usingBigBlocks }).catch((cause: unknown) => {
    throw refusal instanceof Error && /chain ?id/i.test(refusal.message)
      ? new BigBlocksRefusedError()
      : (refusal ?? cause);
  });
  const until = Date.now() + SWITCH_TIMEOUT_MS;
  while (Date.now() < until) {
    if ((await readBigBlocks(config, address).catch(() => !usingBigBlocks)) === usingBigBlocks) return;
    await new Promise((resolve) => setTimeout(resolve, SWITCH_POLL_MS));
  }
  throw new BigBlocksSlowError();
}
