import { useEffect, useRef } from 'react';

import { cellsOf, dotCanvas, type Dots } from './cells';

/** Draws `cols` columns of dots; `colour` reads a custom property as it is at the drawing's place on the page. */
type Paint = (dots: Dots, cols: number, colour: (property: string) => string) => void;

/** A drawing in the site's dots as wide as its box, made anew with every render and whenever the box changes. */
export function useDots(rows: number, paint: Paint) {
  const box = useRef<HTMLSpanElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const el = box.current;
    const c = canvas.current;
    if (!el || !c) return;
    const draw = () => {
      const cells = cellsOf(el.clientWidth);
      const dots = dotCanvas(c, cells, rows);
      const css = getComputedStyle(el);
      if (dots) paint(dots, cells.cols, (property) => css.getPropertyValue(property).trim());
    };
    draw();
    const resized = new ResizeObserver(draw);
    resized.observe(el);
    return () => resized.disconnect();
  });
  return { box, canvas };
}
