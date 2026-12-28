'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { Address } from 'viem';

import { AGENT_KEY_EVENT, loadAgentAddress } from '@/lib/hyperliquid/agentKey';
import { applyReferral } from '@/lib/hyperliquid/referral';
import { accountKeys } from '@/lib/vaults/sources/account';
import type { SetupStep } from '@/lib/vaults/setupSteps';

/** How long a page waits for the code to land before going on without it. */
export const REFERRAL_WAIT_MS = 30_000;

/**
 * Whether to send `setReferrer` now (hyperliquid-facts, referral rows): the leader is here with the vault's API key in
 * this browser, the key is live on Hyperliquid, the step is open (the account has no referral record yet: a record
 * of any kind, N/A included, closes it for good), and nothing was sent this visit.
 */
export function shouldApplyReferral(input: {
  isLeader: boolean;
  keyHere: boolean;
  steps: readonly SetupStep[];
  tried: boolean;
}): boolean {
  const keyLive = input.steps.some((s) => s.key === 'key' && s.done);
  const open = input.steps.some((s) => s.key === 'referral' && !s.done && !s.closed);
  return input.isLeader && input.keyHere && keyLive && open && !input.tried;
}

/**
 * Applies the platform referral code to an API vault's HyperCore account, signed by the key in this browser, as soon
 * as the key is live and before any trade: an agent-signed `setReferrer` lands only while the account's lifetime
 * volume is under about $10K; past that Hyperliquid writes `N/A` for good. Once per visit by itself, and on demand
 * (`apply`). Success is the next `referral` read showing the code (the step's fact), never Hyperliquid's `ok`.
 * `settling` is true while the attempt runs, for at most REFERRAL_WAIT_MS, so a terminal can hold the ticket for it.
 */
export function useApplyReferral(
  vault: Address,
  agent: Address | undefined,
  steps: readonly SetupStep[],
  isLeader: boolean,
) {
  const queryClient = useQueryClient();
  const [settling, setSettling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const tried = useRef(false);
  // Read in an effect: the key lives in this browser's storage, which the server render does not have.
  const [keyHere, setKeyHere] = useState(false);
  useEffect(() => {
    const read = () => {
      const address = isLeader ? loadAgentAddress(vault) : null;
      setKeyHere(Boolean(address && agent && address.toLowerCase() === agent.toLowerCase()));
    };
    read();
    window.addEventListener(AGENT_KEY_EVENT, read);
    return () => window.removeEventListener(AGENT_KEY_EVENT, read);
  }, [isLeader, vault, agent]);

  const apply = useCallback(
    async (attempts: number) => {
      if (!loadAgentAddress(vault)) return;
      setSettling(true);
      const cap = setTimeout(() => setSettling(false), REFERRAL_WAIT_MS);
      try {
        const result = await applyReferral(vault, attempts);
        setError(result.ok ? null : result.reason || '');
        // The fact is the account's own answer: the step closes when the read shows the code (or N/A).
        await queryClient.invalidateQueries({ queryKey: accountKeys.referral(vault) });
      } finally {
        clearTimeout(cap);
        setSettling(false);
      }
    },
    [vault, queryClient],
  );

  const due = shouldApplyReferral({ isLeader, keyHere, steps, tried: tried.current });
  useEffect(() => {
    if (!due) return;
    tried.current = true;
    void apply(3);
  }, [due, apply]);

  /** A new key was just made here: the code may be tried again for it. */
  const reset = useCallback(() => {
    tried.current = false;
  }, []);

  return { settling, error, keyHere, apply: () => apply(1), reset };
}
