import { describe, expect, it } from 'vitest';

import { commit, deckCards, EMPTY_DECK, parseCompare, swipeMove, toFront, toggleCompare, undo } from './deck';
import type { VaultStats } from './stats';

const vault = (n: number) => ({ address: `0x${String(n).padStart(40, '0')}` }) as VaultStats;
const list = [vault(1), vault(2), vault(3), vault(4)];
const addr = (v: VaultStats) => v.address;

describe('deck', () => {
  it('leaves out skipped, backed and saved vaults', () => {
    let state = commit(EMPTY_DECK, addr(list[0]), 'skip');
    state = commit(state, addr(list[1]), 'back');
    expect(deckCards(list, state, [addr(list[2])]).map(addr)).toEqual([addr(list[3])]);
  });

  it('undoes the last move and puts that card back on top', () => {
    let state = commit(EMPTY_DECK, addr(list[0]), 'skip');
    state = commit(state, addr(list[1]), 'save');
    const first = undo(state);
    expect(first.undone).toEqual({ address: addr(list[1]), move: 'save' });
    const second = undo(first.state);
    expect(second.undone?.move).toBe('skip');
    expect(second.state).toEqual(EMPTY_DECK);
    const cards = deckCards(list, second.state, []);
    expect(toFront(cards, addr(list[2])).map(addr)).toEqual([list[2], list[0], list[1], list[3]].map(addr));
    expect(undo(EMPTY_DECK).undone).toBeNull();
  });
});

describe('swipe', () => {
  it('reads far or fast drags, ignores short slow ones', () => {
    expect(swipeMove(-120, 10, 400)).toBe('skip');
    expect(swipeMove(130, -20, 400)).toBe('save');
    expect(swipeMove(10, -140, 400)).toBe('back');
    expect(swipeMove(60, 0, 50)).toBe('save');
    expect(swipeMove(60, 0, 400)).toBeNull();
    expect(swipeMove(20, 0, 10)).toBeNull();
  });
});

describe('compare', () => {
  it('keeps at most three picks and refuses a fourth', () => {
    let picks: string[] = [];
    for (const v of list.slice(0, 3)) picks = toggleCompare(picks, addr(v)).picks;
    const fourth = toggleCompare(picks, addr(list[3]));
    expect(fourth.refused).toBe(true);
    expect(fourth.picks).toHaveLength(3);
    expect(toggleCompare(picks, addr(list[0])).picks).toHaveLength(2);
  });

  it('parses a compare link', () => {
    const a = addr(list[0]);
    expect(parseCompare(`${a},${a.toUpperCase().replace('0X', '0x')},nope,${addr(list[1])}`)).toEqual([
      a,
      addr(list[1]),
    ]);
    expect(parseCompare(list.map(addr).join(','))).toHaveLength(3);
    expect(parseCompare(null)).toEqual([]);
  });
});
