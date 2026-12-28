import { describe, expect, it } from 'vitest';

import { isStudioTab, resolveStudioTab, STUDIO_TABS, studioHref } from './tabs';

describe('studio tabs', () => {
  it('has three sections: overview, trading, settings', () => {
    expect([...STUDIO_TABS]).toEqual(['overview', 'trading', 'settings']);
    for (const tab of STUDIO_TABS) expect(isStudioTab(tab)).toBe(true);
    expect(isStudioTab('share')).toBe(false);
  });

  it('sends the old sections where their content moved and anything unknown to Overview', () => {
    expect(resolveStudioTab('settings')).toBe('settings');
    expect(resolveStudioTab('share')).toBe('overview');
    expect(resolveStudioTab('depositors')).toBe('overview');
    expect(resolveStudioTab('nonsense')).toBe('overview');
    expect(resolveStudioTab(null)).toBe('overview');
  });

  it('writes the section into the href', () => {
    expect(studioHref('0xabc', 'trading')).toBe('/vault/0xabc/studio?tab=trading');
    expect(studioHref('0xabc')).toBe('/vault/0xabc/studio?tab=overview');
  });
});
