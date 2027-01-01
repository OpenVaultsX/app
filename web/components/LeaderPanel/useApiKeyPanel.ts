'use client';

import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { zeroAddress, type Address, type Hex } from 'viem';

import { useNow } from '@/lib/hooks/useNow';
import { useReferral } from '@/lib/hooks/useReferral';
import { useTermsAcceptance } from '@/lib/hooks/useTermsAcceptance';
import type { VaultContract } from '@/lib/vaults/contract';
import { useVaultActions } from '@/lib/hooks/useVaultActions';
import {
  AGENT_KEY_EVENT,
  claimAgentKey,
  createAgentKey,
  dropMadeKey,
  keepMadeKey,
  loadAgentAddress,
  loadAgentKey,
} from '@/lib/hyperliquid/agentKey';
import { getInfoClient } from '@/lib/hyperliquid/clients';
import { applyReferral } from '@/lib/hyperliquid/referral';
import { REVEAL_MS, revealWindow } from '@/lib/hyperliquid/reveal';
import { keyExpiry } from '@/lib/vaults/leader';

/**
 * The API key's state: the registered key and its expiry on Hyperliquid, the key this browser holds, the export
 * (held in state for REVEAL_MS at most), the rotation, and the referral code applied through the key.
 */
export function useApiKeyPanel({ vault, details }: { vault: Address; details: VaultContract }) {
  const actions = useVaultActions(vault);
  const { state } = details;
  const [agentAddress, setAgentAddress] = useState<Address | null>(null);
  const [revealed, setRevealed] = useState<Hex | null>(null);
  const referral = useReferral(vault);
  const { ensureAccepted } = useTermsAcceptance();
  const [referralPending, setReferralPending] = useState(false);
  const [referralFailed, setReferralFailed] = useState<string | null>(null);
  const now = useNow(60_000);
  // The same cache entry useVaultReadiness fills (one request for both), once a minute here.
  const agents = useQuery({
    queryKey: ['extra-agents', vault],
    enabled: state.agent !== zeroAddress,
    staleTime: 60_000,
    refetchInterval: 60_000,
    queryFn: () => getInfoClient().extraAgents({ user: vault }),
  });
  const expiry = keyExpiry(agents.data, state.agent, now * 1000);

  useEffect(() => {
    const read = () => {
      setAgentAddress(loadAgentAddress(vault));
      setRevealed(null);
    };
    // Replaced by a transaction that was mined with this page gone: the old key would stay here for good.
    claimAgentKey(vault, state.agent);
    read();
    window.addEventListener(AGENT_KEY_EVENT, read);
    return () => window.removeEventListener(AGENT_KEY_EVENT, read);
  }, [vault, state.agent]);

  // Shown for 30 seconds at most, and hidden the moment the tab is left; unmounting drops it with the state.
  useEffect(() => (revealed ? revealWindow(() => setRevealed(null), REVEAL_MS) : undefined), [revealed]);

  const reveal = () => setRevealed(loadAgentKey(vault)?.privateKey ?? null);

  const rotateKey = async () => {
    const key = createAgentKey();
    keepMadeKey(key);
    if (!(await actions.setAgent(key.address))) return;
    claimAgentKey(vault, key.address);
    // One made for the agent this replaces, if the registering page never saw it mined, is of no use now.
    dropMadeKey(state.agent);
  };

  const setReferral = async () => {
    if (!agentAddress || !(await ensureAccepted())) return;
    setReferralPending(true);
    const applied = await applyReferral(vault, 1);
    setReferralPending(false);
    setReferralFailed(applied.ok ? null : applied.reason);
    await referral.refetch();
  };

  return {
    agentAddress,
    revealed,
    expiry,
    reveal,
    hide: () => setRevealed(null),
    rotateKey: () => rotateKey(),
    rotatePending: actions.pending,
    referral,
    referralPending,
    referralFailed,
    setReferral,
  };
}
