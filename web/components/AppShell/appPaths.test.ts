import { describe, expect, it, vi } from 'vitest';

vi.mock('@/i18n/routing', () => ({ usePathname: () => '/' }));

import { pagePath } from './appPaths';

describe('page paths', () => {
  it('drop the trailing slash of the static export, not the root', () => {
    expect(pagePath('/app/')).toBe('/app');
    expect(pagePath('/app')).toBe('/app');
    expect(pagePath('/')).toBe('/');
  });
});
