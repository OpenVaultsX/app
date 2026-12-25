import { INK_FIELD, INK_INDIGO, INK_PAPER, type InkTones } from './inkArt';

/** Paints an ink sheet to cover the canvas, like background-size: cover, in the given tones: the paper and the indigo
 *  swapped for them. Shared by the vault art (components/VaultArt/InkArt) and the landing page's ink band. */
export function paintInkSheet(
  canvas: HTMLCanvasElement,
  colors: string[],
  points: ArrayLike<number>[],
  tones: InkTones,
) {
  const { paper, indigo } = tones;
  const tone = (color: string) => (color === INK_PAPER ? paper : color === INK_INDIGO ? indigo : color);
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const { width, height } = canvas;
  const scale = Math.max(width, height) / INK_FIELD;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = paper;
  ctx.fillRect(0, 0, width, height);
  ctx.setTransform(scale, 0, 0, scale, (width - INK_FIELD * scale) / 2, (height - INK_FIELD * scale) / 2);
  points.forEach((p, s) => {
    ctx.fillStyle = tone(colors[s]);
    ctx.beginPath();
    ctx.moveTo(p[0], p[1]);
    for (let i = 2; i < p.length; i += 2) ctx.lineTo(p[i], p[i + 1]);
    ctx.closePath();
    ctx.fill();
  });
  ctx.setTransform(1, 0, 0, 1, 0, 0);
}
