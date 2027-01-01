'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { zeroAddress, type Address } from 'viem';

import { useVaultActions } from '@/lib/hooks/useVaultActions';
import {
  claimAgentKey,
  createAgentKey,
  dropMadeKey,
  keepMadeKey,
  parseAgentKey,
  saveAgentKey,
} from '@/lib/hyperliquid/agentKey';

/** The key field's text (cleared on blur and unmount), the paste check against the registered key, and a new key. */
export function useKeyHere({ vault, agent, onReady }: { vault: Address; agent: Address; onReady?: () => void }) {
  const t = useTranslations('KeyHere');
  const actions = useVaultActions(vault);
  const [pasting, setPasting] = useState(false);
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const hasKey = agent.toLowerCase() !== zeroAddress;
  // Whatever was typed goes with the field: nothing of the key stays in state once the leader moves on.
  useEffect(() => () => setText(''), []);
  // The key may be here after all: made for a transaction that was mined with its page gone.
  useEffect(() => {
    if (claimAgentKey(vault, agent)) onReady?.();
  }, [vault, agent]);

  const applyPasted = () => {
    const key = parseAgentKey(text);
    if (!key) return setError(t('notAKey'));
    if (key.address.toLowerCase() !== agent.toLowerCase()) return setError(t('notThisVault'));
    saveAgentKey(vault, key);
    setText('');
    setPasting(false);
    setError(null);
    onReady?.();
  };

  const newKey = async () => {
    const key = createAgentKey();
    keepMadeKey(key);
    if (await actions.setAgent(key.address)) {
      claimAgentKey(vault, key.address);
      // One made for the agent this replaces, if the registering page never saw it mined, is of no use now.
      if (hasKey) dropMadeKey(agent);
      onReady?.();
    }
  };

  return {
    hasKey,
    pasting,
    startPasting: () => setPasting(true),
    text,
    setText,
    clearText: () => setText(''),
    canApply: Boolean(text.trim()),
    applyPasted,
    newKey: () => void newKey(),
    pending: actions.pending,
    error,
    actionError: actions.error,
  };
}
