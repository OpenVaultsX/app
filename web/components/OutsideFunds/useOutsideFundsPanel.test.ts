import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/hooks/useHiddenMarkets', () => ({ useHiddenMarkets: vi.fn() }));
vi.mock('@/lib/hooks/useVaultActions', () => ({ useVaultActions: vi.fn() }));

import type { OutsideItem } from '@/lib/vaults/outside';

import { shownItems } from './useOutsideFundsPanel';

const item = (kind: string, where: string) => ({ kind, where }) as OutsideItem;

describe('shownItems', () => {
  it('leaves out a token whose market reactivate brings back, and keeps everything else', () => {
    const all = [item('token', 'PURR'), item('token', 'HYPE'), item('vault', '0xabc')];
    expect(shownItems(all, [{ label: 'PURR/USDC' }]).map((i) => i.where)).toEqual(['HYPE', '0xabc']);
    expect(shownItems(all, [])).toHaveLength(3);
  });
});
