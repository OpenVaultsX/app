'use client';

import { useState } from 'react';
import { useAccount } from 'wagmi';

import { vaultHref } from '@/components/AppShell/appPaths';
import { studioHref } from '@/components/Studio/tabs';
import { useRouter } from '@/i18n/routing';
import { useSavedVaults } from '@/lib/hooks/useStored';
import { useVaultStats } from '@/lib/hooks/useVaultStats';
import {
  commit,
  deckCards,
  EMPTY_DECK,
  toFront,
  toggleCompare,
  undo,
  type DeckMove,
  type DeckState,
} from '@/lib/vaults/deck';
import { isLedBy, pickVaults } from '@/lib/vaults/discover';
import type { VaultStats } from '@/lib/vaults/stats';

/** Where "Back it" goes: your own vault's studio, the ticket of a vault that takes deposits, else its page (which
 *  says why not). */
export function backHref(vault: VaultStats, address: string | undefined): string {
  return isLedBy(vault, address)
    ? studioHref(vault.address)
    : vault.depositState === 'open'
      ? `${vaultHref(vault)}#deposit`
      : vaultHref(vault);
}

/**
 * Discover on a phone: the deck over the filtered list (skips last for the visit, saves are kept), the open sheet,
 * and the saved vaults picked for the compare view.
 */
export function usePhoneDeck(list: VaultStats[]) {
  const router = useRouter();
  const { address } = useAccount();
  const { stats } = useVaultStats();
  const [saved, setSaved] = useSavedVaults();
  const [state, setState] = useState<DeckState>(EMPTY_DECK);
  const [front, setFront] = useState<string | null>(null);
  const [sheet, setSheet] = useState<'filters' | 'saved' | null>(null);
  const [picks, setPicks] = useState<string[]>([]);
  const [refused, setRefused] = useState(false);
  const cards = toFront(deckCards(list, state, saved), front);
  const savedRows = pickVaults(stats, saved);

  const move = (vault: VaultStats, kind: DeckMove) => {
    const key = vault.address.toLowerCase();
    setFront(null);
    if (kind === 'save' && !saved.includes(key)) setSaved([...saved, key]);
    setState((s) => commit(s, key, kind));
    // "Back it" opens the ticket only for a vault that takes deposits; otherwise the page, which says why not.
    if (kind === 'back') router.push(backHref(vault, address));
  };
  const back = () => {
    const { state: next, undone } = undo(state);
    if (!undone) return;
    if (undone.move === 'save') setSaved(saved.filter((a) => a !== undone.address));
    setState(next);
    setFront(undone.address);
  };
  const pick = (vault: VaultStats) => {
    const next = toggleCompare(picks, vault.address);
    setPicks(next.picks);
    setRefused(next.refused);
  };

  return {
    cards,
    savedRows,
    sheet,
    picks,
    refused,
    /** Anything moved this visit. */
    moved: state.history.length > 0,
    anySeen: state.history.length > 0 || saved.length > 0,
    anySkipped: state.skipped.length > 0,
    isOwn: (vault: VaultStats) => isLedBy(vault, address),
    isPicked: (vault: VaultStats) => picks.includes(vault.address.toLowerCase()),
    move,
    undo: state.history.length ? back : undefined,
    again: () => setState({ ...state, skipped: [] }),
    openSheet: setSheet,
    closeSheet: () => setSheet(null),
    pick,
    unsave: (vault: VaultStats) => setSaved(saved.filter((a) => a !== vault.address.toLowerCase())),
  };
}
