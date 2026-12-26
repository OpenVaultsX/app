import type { VaultStats } from './stats';

/**
 * The swipe deck on phones as plain state: the cards left (the filtered, ordered list minus what was skipped, saved or
 * backed), a move per card, and undo. Compare picks (at most three saved vaults) and the drag's reading live here too.
 */
export type DeckMove = 'skip' | 'save' | 'back';
export type DeckState = { skipped: string[]; backed: string[]; history: { address: string; move: DeckMove }[] };

export const EMPTY_DECK: DeckState = { skipped: [], backed: [], history: [] };

const key = (address: string) => address.toLowerCase();

/** The cards left, in the list's order; the last undone card goes back on top. */
export function deckCards(list: readonly VaultStats[], state: DeckState, saved: readonly string[]): VaultStats[] {
  const out = new Set([...state.skipped, ...state.backed, ...saved].map(key));
  const cards = list.filter((v) => !out.has(key(v.address)));
  return cards;
}

/** Records a move on a card. Saving itself goes to the saved list (the caller); the deck only remembers it for undo. */
export function commit(state: DeckState, address: string, move: DeckMove): DeckState {
  const a = key(address);
  return {
    skipped: move === 'skip' ? [...state.skipped, a] : state.skipped,
    backed: move === 'back' ? [...state.backed, a] : state.backed,
    history: [...state.history, { address: a, move }],
  };
}

/** Takes the last move back; returns the new state and the move undone (the caller unsaves a saved one). */
export function undo(state: DeckState): { state: DeckState; undone: { address: string; move: DeckMove } | null } {
  const last = state.history.at(-1);
  if (!last) return { state, undone: null };
  return {
    state: {
      skipped: state.skipped.filter((a) => a !== last.address),
      backed: state.backed.filter((a) => a !== last.address),
      history: state.history.slice(0, -1),
    },
    undone: last,
  };
}

/** Puts `address` first among the cards (an undone card comes back on top). */
export function toFront(cards: readonly VaultStats[], address: string | null): VaultStats[] {
  if (!address) return [...cards];
  const i = cards.findIndex((v) => key(v.address) === key(address));
  if (i <= 0) return [...cards];
  return [cards[i], ...cards.slice(0, i), ...cards.slice(i + 1)];
}

/** Drag thresholds: a card goes when moved this far or flicked this fast past a short distance. */
export const SWIPE_DISTANCE = 110;
export const FLICK_SPEED = 0.55;
export const FLICK_MIN = 40;

/** What a drag means: left skip, right save, up back it, or nothing (the card returns). `ms`: the drag's length. */
export function swipeMove(dx: number, dy: number, ms: number): DeckMove | null {
  const up = -dy > Math.abs(dx);
  const distance = up ? -dy : Math.abs(dx);
  const fast = distance >= FLICK_MIN && distance / Math.max(1, ms) >= FLICK_SPEED;
  if (distance < SWIPE_DISTANCE && !fast) return null;
  if (up) return 'back';
  return dx < 0 ? 'skip' : 'save';
}

export const COMPARE_MAX = 3;

/** Adds or removes a vault from the compare picks; a fourth is refused (the list comes back unchanged). */
export function toggleCompare(picks: readonly string[], address: string): { picks: string[]; refused: boolean } {
  const a = key(address);
  if (picks.includes(a)) return { picks: picks.filter((p) => p !== a), refused: false };
  if (picks.length >= COMPARE_MAX) return { picks: [...picks], refused: true };
  return { picks: [...picks, a], refused: false };
}

/** The vaults of a `?v=0x..,0x..` compare link: valid addresses, lowercased, no repeats, at most three. */
export function parseCompare(param: string | null): string[] {
  if (!param) return [];
  const seen = new Set<string>();
  for (const part of param.split(',')) {
    const a = part.trim().toLowerCase();
    if (/^0x[0-9a-f]{40}$/.test(a)) seen.add(a);
  }
  return [...seen].slice(0, COMPARE_MAX);
}
