'use client';

import { useCallback, useEffect, useState } from 'react';
import type { Address } from 'viem';

import { useShowcaseNumbers } from '@/lib/hooks/useShowcaseNumbers';
import { useVaultContract } from '@/lib/hooks/useVaultContract';
import { useVaultProfile } from '@/lib/hooks/useVaultProfile';
import { useTheme } from '@/lib/theme';
import { MIN_USEFUL_DEPOSIT } from '@/lib/vaults/math';
import { depositCapFor } from '@/lib/vaults/quotes';

/** The editor is open while the address ends in #edit (the vault page's "Edit showcase" link). */
function useEditHash(): [boolean, (on: boolean) => void] {
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    const read = () => setEditing(window.location.hash === '#edit');
    read();
    window.addEventListener('hashchange', read);
    return () => window.removeEventListener('hashchange', read);
  }, []);
  const set = useCallback((on: boolean) => {
    const { pathname, search } = window.location;
    window.history.replaceState(window.history.state, '', `${pathname}${search}${on ? '#edit' : ''}`);
    setEditing(on);
  }, []);
  return [editing, set];
}

/** The showcase page's vault, its saved profile, whether the visitor leads it, and the editor's open state. */
export function useVaultShowcase(vault: Address) {
  const { icon } = useTheme();
  const { details, user, isLoading, error } = useVaultContract(vault);
  const { numbers, leaderShares, leaderLocked } = useShowcaseNumbers(vault, details);
  const showcase = useVaultProfile(vault);
  const [editing, setEditing] = useEditHash();

  const isLeader = Boolean(details) && user?.toLowerCase() === details?.state.leader.toLowerCase();
  const cap = !details || leaderShares === undefined ? null : depositCapFor(details, leaderShares, false, leaderLocked);
  const depositsClosed = cap !== null && cap < MIN_USEFUL_DEPOSIT;

  return {
    icon,
    loading: isLoading || showcase.isLoading,
    found: !error && Boolean(details) && Boolean(numbers),
    details,
    numbers,
    isLeader,
    depositsClosed,
    profile: showcase.profile ?? null,
    available: showcase.available,
    editing,
    setEditing,
  };
}
