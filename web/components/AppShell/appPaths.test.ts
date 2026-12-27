import { describe, expect, it, vi } from 'vitest';

vi.mock('@/i18n/routing', () => ({ usePathname: () => '/' }));

import { isAppShellPath, pagePath } from './appPaths';

describe('page paths', () => {
  it('drop the trailing slash of the static export, not the root', () => {
    expect(pagePath('/app/')).toBe('/app');
    expect(pagePath('/app')).toBe('/app');
    expect(pagePath('/')).toBe('/');
  });

  it('put the app pages in the shell on both hosts', () => {
    for (const path of ['/app', '/app/', '/portfolio/', '/vault/0xabc/', '/vault/0xabc/studio/', '/hyperliquid/0xdef/'])
      expect(isAppShellPath(path)).toBe(true);
    for (const path of ['/', '/how-it-works/', '/vault/0xabc/trade/', '/vault/0xabc/welcome/'])
      expect(isAppShellPath(path)).toBe(false);
  });
});
