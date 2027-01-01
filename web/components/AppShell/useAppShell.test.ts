import { describe, expect, it, vi } from 'vitest';

vi.mock('@/i18n/routing', () => ({ usePathname: () => '/' }));
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams() }));

import { isOnPath } from './useAppShell';
import { studioVaultOf } from './useSidebar';

const VAULT = '0xAbCdEf0000000000000000000000000000000001';

describe('isOnPath', () => {
  it('keeps a vault page, a Hyperliquid vault and the comparison under Discover', () => {
    for (const path of ['/app', `/vault/${VAULT}`, `/vault/${VAULT}/trade`, `/hyperliquid/${VAULT}`, '/compare']) {
      expect(isOnPath(path, '/app')).toBe(true);
    }
    expect(isOnPath('/portfolio', '/app')).toBe(false);
  });

  it('puts the leader’s own pages of a vault under Your vaults, not Discover', () => {
    for (const path of [`/vault/${VAULT}/studio`, `/vault/${VAULT}/created`, '/create']) {
      expect(isOnPath(path, '/create')).toBe(true);
      expect(isOnPath(path, '/app')).toBe(false);
    }
  });

  it('matches every docs page, and other entries only exactly', () => {
    expect(isOnPath('/docs/vaults/fees', '/docs')).toBe(true);
    expect(isOnPath('/portfolio', '/portfolio')).toBe(true);
    expect(isOnPath('/portfolio/x', '/portfolio')).toBe(false);
  });
});

describe('studioVaultOf', () => {
  it('reads the studio’s vault, lower-cased, and nothing elsewhere', () => {
    expect(studioVaultOf(`/vault/${VAULT}/studio`)).toBe(VAULT.toLowerCase());
    expect(studioVaultOf(`/vault/${VAULT}`)).toBeNull();
    expect(studioVaultOf(`/vault/${VAULT}/created`)).toBeNull();
  });
});
