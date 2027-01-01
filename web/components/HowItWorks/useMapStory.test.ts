import { describe, expect, it } from 'vitest';

import { CHAPTERS, EDGES } from './mapData';
import { litBy } from './useMapStory';

describe('litBy', () => {
  it('lights every arrow in the overview', () => {
    expect(litBy(0).lit.size).toBe(EDGES.length);
  });

  it('lights a chapter’s arrows and the boxes at their ends only', () => {
    const create = CHAPTERS.findIndex((chapter) => chapter.id === 'create');
    const { lit, litNodes } = litBy(create);
    expect([...lit].sort()).toEqual(['clones', 'creationFee']);
    const ends = EDGES.filter((edge) => lit.has(edge.id)).flatMap((edge) => [edge.from, edge.to]);
    expect([...litNodes].sort()).toEqual([...new Set(ends)].sort());
    expect(litNodes.has('hlVault')).toBe(false);
  });
});
