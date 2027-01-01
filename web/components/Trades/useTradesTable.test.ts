import { afterEach, describe, expect, it, vi } from 'vitest';

import type { TradeRow } from '@/lib/data';
import { renderHook } from '@/test/hookHarness';

import { useFresh } from './useTradesTable';

vi.mock('react', async (original) => ({
  ...(await original<typeof import('react')>()),
  ...(await import('@/test/hookHarness')).react,
}));
vi.mock('@/i18n/routing', () => ({ useRouter: () => ({ push: () => undefined }) }));

const rows = (...ids: string[]) => ids.map((id) => ({ id }) as TradeRow);

afterEach(() => {
  vi.useRealTimers();
});

describe('useFresh', () => {
  it('tints only the rows that came in after the first read, for a moment', () => {
    vi.useFakeTimers();
    let shown: TradeRow[] | null = null;
    const view = renderHook(() => useFresh(shown));
    shown = rows('a', 'b');
    view.rerender();
    expect([...view.rerender()]).toEqual([]);

    shown = rows('c', 'a', 'b');
    view.rerender();
    expect([...view.rerender()]).toEqual(['c']);
    vi.advanceTimersByTime(1200);
    expect([...view.rerender()]).toEqual([]);
  });
});
