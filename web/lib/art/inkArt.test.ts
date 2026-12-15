import { describe, expect, it } from 'vitest';

import { applyInkStep, flowAt, inkArt, INK_PAPER, inkReturn, inkSheet, prepareFlow, type InkShape } from './inkArt';

const A = '0x00000000000000000000000000000000000000a1';
const B = '0x00000000000000000000000000000000000000b2';
const inksUsed = (address: string, monthReturn: number | null) =>
  inkArt(address, monthReturn).steps.flatMap((step) =>
    step.kind === 'drop' && step.color !== INK_PAPER ? [step.color] : [],
  );
const share = (colors: string[], palette: string[]) => colors.filter((c) => palette.includes(c)).length / colors.length;

describe('inkArt', () => {
  it('drops the same ink for the same vault and different ink for another', () => {
    expect(inkArt(A, 0.1)).toEqual(inkArt(A, 0.1));
    expect(inkArt(A, 0.1).steps).not.toEqual(inkArt(B, 0.1).steps);
  });

  it('uses green and gold for gains, vermilion for losses, and never mixes them', () => {
    const gain = inkArt(A, 0.2).inks;
    const loss = inkArt(A, -0.2).inks;
    expect(gain).toContain('#2f6b4f');
    expect(loss).toContain('#b8432c');
    expect(gain).not.toContain('#b8432c');
    expect(loss).not.toContain('#2f6b4f');
  });

  it('uses more of the bright inks the further the return is from flat', () => {
    const accents = inkArt(A, 0.3).inks.slice(1);
    const flat = [A, B].map((address) => share(inksUsed(address, 0.01), accents));
    const far = [A, B].map((address) => share(inksUsed(address, 0.3), accents));
    expect(far[0] + far[1]).toBeGreaterThan(flat[0] + flat[1]);
    expect(inkArt(A, -0.6).intensity).toBe(1);
  });

  it('pushes earlier rings outward with every drop and keeps them finite', () => {
    const steps = inkArt(A, 0.1).steps.slice(0, 6);
    const first = steps[0];
    if (first.kind !== 'drop') throw new Error('the sheet starts with a drop');
    const shapes: InkShape[] = [];
    applyInkStep(shapes, first);
    const reach = () => Math.hypot(shapes[0].points[0] - first.x, shapes[0].points[1] - first.y);
    const before = reach();
    for (const step of steps.slice(1)) applyInkStep(shapes, step);
    expect(shapes).toHaveLength(6);
    expect(reach()).toBeGreaterThan(before);
    for (const shape of shapes) expect(shape.points.every(Number.isFinite)).toBe(true);
  });

  it('keeps the settled sheet moving a little, back and forth, without drifting away', () => {
    const spec = inkArt(A, 0.1);
    const shapes: InkShape[] = [];
    for (const step of spec.steps) applyInkStep(shapes, step);
    const sheet = prepareFlow(shapes, spec.flow);
    const at = (t: number) => {
      const out = sheet.base.map((base) => new Float32Array(base.length));
      flowAt(sheet, t, out);
      return out;
    };
    const shift = (a: Float32Array[], b: Float32Array[]) =>
      Math.max(...a.map((points, s) => Math.max(...points.map((value, i) => Math.abs(value - b[s][i])))));
    expect(shift(at(0), at(3))).toBeGreaterThan(1);
    expect(shift(at(0), sheet.base)).toBeLessThan(120);
  });

  it('gives the settled sheet in one call, the same as marbling step by step', () => {
    const spec = inkArt(A, 0.1);
    const shapes: InkShape[] = [];
    for (const step of spec.steps) applyInkStep(shapes, step);
    const sheet = inkSheet(A, 0.1);
    expect(sheet.colors).toEqual(shapes.map((shape) => shape.color));
    expect(Array.from(sheet.base[3])).toEqual(Array.from(Float32Array.from(shapes[3].points)));
  });

  it('rounds the return to half a percent, keeping a tiny loss a loss', () => {
    expect(inkReturn(null)).toBeNull();
    expect(inkReturn(0.1234)).toBe(0.125);
    expect(inkReturn(0.1226)).toBe(0.125);
    expect(inkReturn(-0.0004)).toBeLessThan(0);
    expect(inkReturn(0.0004)).toBe(0);
    expect(inkArt(A, inkReturn(-0.0004)).inks).toEqual(inkArt(A, -0.2).inks);
  });
});
