import { INK_FIELD, INK_INDIGO, INK_PAPER, type FlowSheet, type InkTones } from './inkArt';

/** Points closer than this to the one before them are left out: under a pixel at the size a link preview is drawn. */
const MIN_STEP = 0.75;

/** An ink sheet as an SVG document that covers a box, like paintInkSheet on a canvas: for places without a canvas. */
export function inkSvg(sheet: Pick<FlowSheet, 'colors' | 'base'>, width: number, height: number, tones: InkTones) {
  const tone = (color: string) => (color === INK_PAPER ? tones.paper : color === INK_INDIGO ? tones.indigo : color);
  const paths = sheet.base.map((points, s) => {
    let d = '';
    let px = Infinity;
    let py = Infinity;
    for (let i = 0; i < points.length; i += 2) {
      const x = points[i];
      const y = points[i + 1];
      if (Math.abs(x - px) < MIN_STEP && Math.abs(y - py) < MIN_STEP) continue;
      d += `${d ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`;
      px = x;
      py = y;
    }
    return `<path fill="${tone(sheet.colors[s])}" d="${d}Z"/>`;
  });
  const side = Math.max(width, height);
  const box = [((side - width) / 2 / side) * INK_FIELD, ((side - height) / 2 / side) * INK_FIELD];
  const view = [...box, (width / side) * INK_FIELD, (height / side) * INK_FIELD].map((n) => Number(n.toFixed(2)));
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${view.join(' ')}">` +
    `<rect x="${view[0]}" y="${view[1]}" width="${view[2]}" height="${view[3]}" fill="${tones.paper}"/>` +
    `${paths.join('')}</svg>`
  );
}
