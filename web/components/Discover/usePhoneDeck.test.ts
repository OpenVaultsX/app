import { describe, expect, it, vi } from 'vitest';

import type { VaultStats } from '@/lib/vaults/stats';

import { backHref } from './usePhoneDeck';

vi.mock('@/i18n/routing', () => ({ useRouter: () => ({ push: () => undefined }) }));

const ME = '0x1111111111111111111111111111111111111111';
const VAULT = '0x2222222222222222222222222222222222222222';
const vault = (over: Partial<VaultStats>) =>
  ({ address: VAULT, leader: ME, mode: 'public', depositState: 'open', ...over }) as VaultStats;

describe('backHref', () => {
  it('opens the studio of your own vault, the ticket of an open vault, else the page that says why not', () => {
    expect(backHref(vault({}), ME)).toBe(`/vault/${VAULT}/studio?tab=overview`);
    expect(backHref(vault({}), undefined)).toBe(`/vault/${VAULT}#deposit`);
    expect(backHref(vault({ depositState: 'closed' } as Partial<VaultStats>), undefined)).toBe(`/vault/${VAULT}`);
  });
});
