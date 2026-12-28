'use client';

import { useEffect, useMemo, useState } from 'react';
import { ExchangeClient, HttpTransport } from '@nktkas/hyperliquid';
import type { Address } from 'viem';

import { isTestnet } from '@/lib/config/network';
import { AGENT_KEY_EVENT, agentAccount, loadAgentAddress } from '@/lib/hyperliquid/agentKey';

/**
 * Exchange client signed by the vault's API key from this browser. Orders it signs trade the vault's HyperCore
 * account directly (the key is registered on that account by the vault contract), so no vaultAddress is needed.
 * The hook holds the key's address only; the client reads the key from storage each time it signs.
 */
export function useAgentExchange(vault: Address) {
  const [agentAddress, setAgentAddress] = useState<Address | null>(null);

  useEffect(() => {
    const read = () => setAgentAddress(loadAgentAddress(vault));
    read();
    window.addEventListener(AGENT_KEY_EVENT, read);
    return () => window.removeEventListener(AGENT_KEY_EVENT, read);
  }, [vault]);

  const exchange = useMemo(
    () =>
      agentAddress
        ? new ExchangeClient({
            transport: new HttpTransport({ isTestnet }),
            wallet: agentAccount(vault, agentAddress),
          })
        : null,
    [vault, agentAddress],
  );

  return { exchange, agentAddress };
}
