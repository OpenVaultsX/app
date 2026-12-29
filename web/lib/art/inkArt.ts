/**
 * "Floating ink" (suminagashi) art for a vault, the second look besides the lava of vaultArt.ts. Drops of ink and of
 * clear water fall in turn at a few points of a sheet of water; every new drop pushes the rings already there outward
 * (the classic marbling map p' = c + (p - c)·√(1 + r²/|p - c|²)), then the water is stirred by a slow vortex or two.
 * The vault's address seeds where the drops fall, how many rings and how the water turns (stable per vault); its
 * 30-day return picks the inks: indigo with green and gold for gains, with vermilion for losses, indigo and grey with
 * no history, more of the bright inks the further the return is from flat (saturating at ±30%). Once settled, the
 * water keeps moving: two vortices hold a small fixed twist while their centres circle slowly at a steady pace (the
 * flow), so the sheet drifts without stopping or turning back, and never twists further than that.
 */
import { INK } from '@/lib/design/tokens';

import { clamp, seededRandom } from './vaultArt';

/** Side of the square sheet the art is computed on; the component scales it to cover its box. */
export const INK_FIELD = 400;
export const INK_PAPER: string = INK.paper;
export const INK_INDIGO: string = INK.indigo;
const INDIGO = INK_INDIGO;

/** The two colours a sheet takes from the page's theme when painted: the paper (and the clear water) and the darkest
 *  ink. The sheet is computed once in INK_PAPER and INK_INDIGO; these are swapped in when it is painted. */
export type InkTones = { paper: string; indigo: string };
export const DEFAULT_TONES: InkTones = { paper: INK_PAPER, indigo: INK_INDIGO };
const ACCENTS = {
  gain: [INK.green, '#c0923a', '#264d70'],
  loss: [INK.vermilion, '#c9823a', '#5b2a2a'],
  none: ['#56657e', '#2b2f36'],
} as const;

/** One step of the marbling: a drop (centre, radius, colour) or a turn of the water (centre, reach, angle). */
export type InkStep =
  | { kind: 'drop'; x: number; y: number; r: number; color: string }
  | { kind: 'swirl'; x: number; y: number; reach: number; angle: number };

/** A vortex of the settled sheet: a twist of `amplitude` (radians) about a centre that circles (x, y) once a `period`
 *  (seconds), starting at `phase`. */
export type InkFlow = { x: number; y: number; reach: number; amplitude: number; period: number; phase: number };

export type InkSpec = { steps: InkStep[]; inks: string[]; intensity: number; flow: InkFlow[] };

export function inkArt(address: string, monthReturn: number | null): InkSpec {
  const random = seededRandom(address.toLowerCase());
  const intensity = monthReturn === null ? 0 : clamp(Math.abs(monthReturn) / 0.3, 0, 1);
  const accents = monthReturn === null ? ACCENTS.none : monthReturn >= 0 ? ACCENTS.gain : ACCENTS.loss;
  // Near flat the sheet is mostly indigo; far from flat the bright inks take over.
  const accentShare = monthReturn === null ? 0.5 : 0.2 + 0.65 * intensity;
  const pick = () => (random() < accentShare ? accents[Math.floor(random() * accents.length)] : INDIGO);

  const steps: InkStep[] = [];
  const centres = 3 + (random() < 0.4 ? 1 : 0);
  for (let c = 0; c < centres; c++) {
    const x = INK_FIELD * (0.15 + random() * 0.7);
    const y = INK_FIELD * (0.15 + random() * 0.7);
    const base = INK_FIELD * (0.055 + random() * 0.03);
    const rings = 9 + Math.floor(random() * 6);
    for (let ring = 0; ring < rings; ring++) {
      steps.push({ kind: 'drop', x, y, r: base * (0.8 + random() * 0.5), color: pick() });
      steps.push({ kind: 'drop', x, y, r: base * (0.5 + random() * 0.9), color: INK_PAPER });
    }
  }
  // The stir: one or two vortices, each split into small turns so the animation can show it happening.
  const vortices = 1 + (random() < 0.6 ? 1 : 0);
  for (let v = 0; v < vortices; v++) {
    const x = INK_FIELD * (0.25 + random() * 0.5);
    const y = INK_FIELD * (0.25 + random() * 0.5);
    const angle = (random() < 0.5 ? -1 : 1) * (1.2 + random() * 1.4);
    const reach = INK_FIELD * (0.18 + random() * 0.14);
    for (let k = 0; k < 30; k++) steps.push({ kind: 'swirl', x, y, reach, angle: angle / 30 });
  }
  const tilt = (random() - 0.5) * 0.6;
  for (let k = 0; k < 15; k++) {
    steps.push({ kind: 'swirl', x: INK_FIELD / 2, y: INK_FIELD / 2, reach: INK_FIELD * 0.9, angle: tilt / 15 });
  }

  // Drawn last from the same seed, so the marbling above does not change when the flow is tuned.
  const flow: InkFlow[] = Array.from({ length: 2 }, () => ({
    x: INK_FIELD * (0.2 + random() * 0.6),
    y: INK_FIELD * (0.2 + random() * 0.6),
    reach: INK_FIELD * (0.2 + random() * 0.15),
    amplitude: (random() < 0.5 ? -1 : 1) * (0.12 + random() * 0.1),
    period: 40 + random() * 20,
    phase: random() * Math.PI * 2,
  }));

  return { steps, inks: [INDIGO, ...accents], intensity, flow };
}

/** A ring of ink as a closed polygon, flat [x0, y0, x1, y1, …]. */
export type InkShape = { color: string; points: number[] };

/** Longest edge kept after a step; longer ones are split so stretched rings stay smooth. */
const MAX_EDGE = 3;

function refine(points: number[]): number[] {
  const out: number[] = [];
  for (let i = 0; i < points.length; i += 2) {
    const x = points[i];
    const y = points[i + 1];
    const j = (i + 2) % points.length;
    const dx = points[j] - x;
    const dy = points[j + 1] - y;
    out.push(x, y);
    const length = Math.hypot(dx, dy);
    if (length > MAX_EDGE) {
      const parts = Math.min(8, Math.ceil(length / MAX_EDGE));
      for (let q = 1; q < parts; q++) out.push(x + (dx * q) / parts, y + (dy * q) / parts);
    }
  }
  return out;
}

function ring(x: number, y: number, r: number, color: string): InkShape {
  const points: number[] = [];
  const n = 90;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    points.push(x + r * Math.cos(a), y + r * Math.sin(a));
  }
  return { color, points };
}

/** Applies one step to the sheet in place. */
export function applyInkStep(shapes: InkShape[], step: InkStep): void {
  for (const shape of shapes) {
    const p = shape.points;
    for (let i = 0; i < p.length; i += 2) {
      const dx = p[i] - step.x;
      const dy = p[i + 1] - step.y;
      if (step.kind === 'drop') {
        const f = Math.sqrt(1 + (step.r * step.r) / (dx * dx + dy * dy || 1e-6));
        p[i] = step.x + dx * f;
        p[i + 1] = step.y + dy * f;
      } else {
        const turn = step.angle * Math.exp(-Math.hypot(dx, dy) / step.reach);
        const cos = Math.cos(turn);
        const sin = Math.sin(turn);
        p[i] = step.x + dx * cos - dy * sin;
        p[i + 1] = step.y + dx * sin + dy * cos;
      }
    }
    shape.points = refine(p);
  }
  if (step.kind === 'drop') shapes.push(ring(step.x, step.y, step.r, step.color));
}

/**
 * The settled sheet prepared for the flow: every point's offset from each vortex and how strongly that vortex holds
 * it, computed once, so a frame is a few multiplications per point.
 */
export type FlowSheet = { colors: string[]; base: Float32Array[]; weights: Float32Array[][]; flow: InkFlow[] };

export function prepareFlow(shapes: InkShape[], flow: InkFlow[]): FlowSheet {
  return {
    colors: shapes.map((shape) => shape.color),
    base: shapes.map((shape) => Float32Array.from(shape.points)),
    weights: shapes.map((shape) =>
      flow.map((vortex) => {
        const w = new Float32Array(shape.points.length / 2);
        for (let i = 0; i < w.length; i++) {
          const d = Math.hypot(shape.points[2 * i] - vortex.x, shape.points[2 * i + 1] - vortex.y);
          w[i] = Math.exp(-d / vortex.reach);
        }
        return w;
      }),
    ),
    flow,
  };
}

/**
 * The sheet at time t (seconds) into out (same layout as base). The turns are small (under a quarter radian), so
 * rotation is taken to first order: x' = x − a·dy, y' = y + a·dx.
 */
export function flowAt(sheet: FlowSheet, t: number, out: Float32Array[]): void {
  // The twist eases in over the first seconds, so the settled sheet does not jump when the flow starts.
  const ramp = Math.min(1, t / 4);
  const ease = ramp * ramp * (3 - 2 * ramp);
  const vortices = sheet.flow.map((v) => {
    const turn = (2 * Math.PI * t) / v.period + v.phase;
    const orbit = v.reach * 0.3;
    return { x: v.x + orbit * Math.cos(turn), y: v.y + orbit * Math.sin(turn), angle: v.amplitude * ease };
  });
  sheet.base.forEach((base, s) => {
    const target = out[s];
    target.set(base);
    vortices.forEach((vortex, v) => {
      const w = sheet.weights[s][v];
      for (let i = 0; i < w.length; i++) {
        const dx = target[2 * i] - vortex.x;
        const dy = target[2 * i + 1] - vortex.y;
        const a = vortex.angle * w[i];
        target[2 * i] = vortex.x + dx - a * dy;
        target[2 * i + 1] = vortex.y + dy + a * dx;
      }
    });
  });
}

/** The settled sheet of a vault, ready for the flow: the whole marbling at once (a tenth of a second or so, which is
 *  why the page asks the workers of inkSheets.ts for it). */
export function inkSheet(address: string, monthReturn: number | null): FlowSheet {
  const spec = inkArt(address, monthReturn);
  const shapes: InkShape[] = [];
  for (const step of spec.steps) applyInkStep(shapes, step);
  return prepareFlow(shapes, spec.flow);
}

/** A 30-day return rounded to the half percent the art is drawn for, so small moves of the figure keep the same sheet;
 *  a loss too small to round stays a loss (its inks are the loss inks). */
export function inkReturn(monthReturn: number | null): number | null {
  if (monthReturn === null) return null;
  const rounded = Math.round(monthReturn * 200) / 200;
  return rounded === 0 ? (monthReturn < 0 ? -Number.EPSILON : 0) : rounded;
}
