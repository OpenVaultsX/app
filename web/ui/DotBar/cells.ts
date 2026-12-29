/** The dot matrix that meters, sliders and the create form's chart are drawn in: square cells on whole device pixels. */
const CELL = 3;
const GAP = 1;

/** The height of so many rows, in CSS pixels. */
export const rowsHeight = (rows: number) => rows * (CELL + GAP) - GAP;

/**
 * The cells that fit a width in CSS pixels, or a fixed number of columns, in device pixels. The pitch is rounded rather
 * than the cell and the gap apart, so rows keep to `rowsHeight` on a screen scaled to 150% too.
 */
export function cellsOf(width: number, columns?: number, scale = window.devicePixelRatio || 1) {
  const dpr = Math.min(3, Math.max(1, scale));
  const gap = Math.floor(GAP * dpr);
  const pitch = Math.round((CELL + GAP) * dpr);
  const cols = columns ?? Math.max(1, Math.floor((Math.floor(width * dpr) + gap) / pitch));
  return { dpr, cell: pitch - gap, pitch, cols };
}

/** Sizes a canvas to whole cells and wipes it; `fill` paints a column's cells from one row up to another. Null where a
 *  canvas cannot be drawn on. */
export function dotCanvas(
  canvas: HTMLCanvasElement,
  { dpr, cell, pitch, cols }: ReturnType<typeof cellsOf>,
  rows: number,
) {
  const w = cols * pitch - (pitch - cell);
  const h = rows * pitch - (pitch - cell);
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
    canvas.style.width = `${w / dpr}px`;
    canvas.style.height = `${h / dpr}px`;
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.globalAlpha = 1;
  ctx.clearRect(0, 0, w, h);
  const fill = (col: number, from: number, to: number) => {
    for (let row = from; row < to; row++) ctx.fillRect(col * pitch, row * pitch, cell, cell);
  };
  return { ctx, fill };
}

export type Dots = NonNullable<ReturnType<typeof dotCanvas>>;
