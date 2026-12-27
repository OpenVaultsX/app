import { describe, expect, it } from 'vitest';

import fixture from './__fixtures__/spotMetaAndAssetCtxs.json';
import { spotMarketStats } from './useMarketData';

/**
 * spotMetaAndAssetCtxs lists only live pairs in `universe` but returns a context for every spot index, so the two
 * arrays do not line up. The fixture is the live mainnet answer of 2026-12-27 trimmed to the five allowed pairs, with
 * the contexts a positional lookup gave them placed where it found them.
 */
describe('spotMarketStats', () => {
  const stats = spotMarketStats(fixture.universe, fixture.ctxs);
  const label = (pair: { tokens: number[] }) =>
    pair.tokens.map((index) => fixture.tokens.find((token) => token.index === index)?.name).join('/');

  it('gives every pair its own context, matched by name, not by position', () => {
    expect(stats.get('PURR/USDC')?.markPx).toBe(0.075226);
    const hype = stats.get('@107');
    expect(hype).toMatchObject({ markPx: 69.114, prevDayPx: 69.247, openInterest: null, funding: null });
    expect(hype?.dayVolume).toBeCloseTo(13_863_413.77, 2);
    expect(stats.get('@142')?.markPx).toBe(49767);
    expect(stats.get('@151')?.markPx).toBe(1593.8);
    expect(stats.get('@272')?.markPx).toBe(806.46);
    expect(label(fixture.universe[1])).toBe('HYPE/USDC');
    expect(label(fixture.universe[2])).toBe('UBTC/USDC');
  });

  it('never shows the figures the positional lookup showed (the bug: HYPE at 0.0507, UBTC at 0.000018)', () => {
    const wrong = fixture.universe.map((pair, i) => Number(fixture.ctxs[i].markPx));
    expect(wrong.slice(1)).toEqual([0.050707, 0.000018, 0.000147, 0.011131]);
    for (const [i, pair] of fixture.universe.entries()) {
      if (i === 0) continue;
      expect(stats.get(pair.name)?.markPx).not.toBe(wrong[i]);
    }
  });

  it('leaves out a pair with no context and ignores contexts of unlisted indexes', () => {
    const partial = spotMarketStats([{ name: '@107' }, { name: '@999' }], fixture.ctxs);
    expect([...partial.keys()]).toEqual(['@107']);
  });
});
