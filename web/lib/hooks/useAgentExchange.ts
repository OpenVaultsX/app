'use client';

import { useEffect, useMemo, useState } from 'react';
import { ExchangeClient, HttpTransport } from '@nktkas/hyperliquid';
import type { Address } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

import { isTestnet } from '@/lib/config/network';
import { loadAgentKey, type AgentKey } from '@/lib/hyperliquid/agentKey';

/**
 * Exchange client signed by the vault's API key from this browser. Orders it signs trade the vault's HyperCore
 * account directly (the key is registered on that account by the vault contract), so no vaultAddress is needed.
 */
export function useAgentExchange(vault: Address) {
  const [key, setKey] = useState<AgentKey | null>(null);

  useEffect(() => setKey(loadAgentKey(vault)), [vault]);

  const exchange = useMemo(
    () =>
      key
        ? new ExchangeClient({
            transport: new HttpTransport({ isTestnet }),
            wallet: privateKeyToAccount(key.privateKey),
          })
        : null,
    [key],
  );

  return { exchange, agentKey: key };
}
