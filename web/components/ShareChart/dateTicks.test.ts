import { describe, expect, it } from 'vitest';

import { dateTicks } from './ShareChart';

describe('dateTicks', () => {
  it('spaces the four dates evenly in time, whatever the sampling', () => {
    expect(dateTicks(0, 90 * 86_400)).toEqual([0, 30 * 86_400, 60 * 86_400, 90 * 86_400]);
  });

  it('gives one date for a single moment', () => {
    expect(dateTicks(100, 100)).toEqual([100]);
  });
});
