import { describe, expect, it } from 'vitest';

import { stampOpacity } from './useDeck';

describe('stampOpacity', () => {
  it('shows Skip on a drag left and Save on a drag right, full at 110px', () => {
    expect(stampOpacity('skip', -55, 0, null)).toBeCloseTo(0.5);
    expect(stampOpacity('save', -55, 0, null)).toBe(0);
    expect(stampOpacity('save', 220, 0, null)).toBe(1);
  });

  it('shows only Back on a drag up past 20px, and none of the side stamps then', () => {
    expect(stampOpacity('back', 0, -60, null)).toBeCloseTo(0.5);
    expect(stampOpacity('back', 0, -15, null)).toBe(0);
    expect(stampOpacity('skip', -10, -60, null)).toBe(0);
  });

  it('shows the stamp of the move the card flies off with in full', () => {
    expect(stampOpacity('back', 0, 0, 'back')).toBe(1);
    expect(stampOpacity('skip', 0, 0, 'back')).toBe(0);
  });
});
