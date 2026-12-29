import { expect, it } from 'vitest';

import { cellsOf, rowsHeight } from './cells';

it('keeps rows to their height and columns to the width whatever the screen is scaled to', () => {
  for (const scale of [1, 1.25, 1.5, 1.75, 2, 2.5, 3]) {
    const { dpr, cell, pitch, cols } = cellsOf(270, undefined, scale);
    const css = (cells: number) => (cells * pitch - (pitch - cell)) / dpr;
    expect(Math.abs(css(25) - rowsHeight(25))).toBeLessThan(0.5);
    expect(css(cols)).toBeLessThanOrEqual(270);
    expect(css(cols + 1)).toBeGreaterThan(270);
  }
});
