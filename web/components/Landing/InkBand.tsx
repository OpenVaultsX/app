'use client';

import React, { useEffect, useRef } from 'react';

import type { FlowSheet } from '@/lib/art/inkArt';
import { paintInkSheet } from '@/lib/art/inkPaint';
import { requestSheet } from '@/lib/art/inkSheets';
import { HERO_INK } from '@/lib/config/site';
import { BAND_INK } from '@/lib/design/tokens';
import { REDUCED_MOTION_QUERY } from '@/lib/utils/motion';

/** The sheet behind the hero is the same marbling as a vault's art (lib/art/inkArt.ts), seeded by a fixed name.
 *  It is painted once at this size, then warped per frame into a small canvas the page stretches. */
const SOURCE_W = 640;
const SOURCE_H = 220;
const OUT_H = 110;
/** A whole warp cycle (ms) and the shortest gap between frames: the water moves slowly. */
const CYCLE_MS = 40_000;
const FRAME_MS = 40;
const TONES = BAND_INK;

/** The painted sheet as near-black green-grey pixels, ready to copy (one 32-bit word per pixel). */
function shimmerPalette(sheet: FlowSheet): Uint32Array {
  const source = document.createElement('canvas');
  source.width = SOURCE_W;
  source.height = SOURCE_H;
  paintInkSheet(source, sheet.colors, sheet.base, TONES);
  const data = source.getContext('2d')?.getImageData(0, 0, SOURCE_W, SOURCE_H).data;
  const palette = new Uint32Array(SOURCE_W * SOURCE_H);
  if (!data) return palette;
  const littleEndian = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
  for (let i = 0, j = 0; i < palette.length; i++, j += 4) {
    const light = 0.3 * data[j] + 0.59 * data[j + 1] + 0.11 * data[j + 2];
    const n = Math.pow(Math.min(1, Math.max(0, (light - 12) / 140)), 0.85);
    const r = (10 + n * 26) | 0;
    const g = (11 + n * 38) | 0;
    const b = (12 + n * 31) | 0;
    palette[i] = littleEndian
      ? ((255 << 24) | (b << 16) | (g << 8) | r) >>> 0
      : ((r << 24) | (g << 16) | (b << 8) | 255) >>> 0;
  }
  return palette;
}

const SINE = Float32Array.from({ length: 1024 }, (_, i) => Math.sin((i / 1024) * Math.PI * 2));
/** sin(2π·v) from a table: every phase below is a whole number of turns per cycle, so the loop closes. */
const wave = (v: number) => SINE[((v * 1024) | 0) & 1023];
/** Mirrors a coordinate back into [0, n). */
const reflect = (v: number, n: number) => {
  let m = v % (2 * n);
  if (m < 0) m += 2 * n;
  return m < n ? m : 2 * n - 1 - m;
};

/** Starts the band on `canvas`; returns what stops it. */
function run(canvas: HTMLCanvasElement, sheet: FlowSheet): () => void {
  const palette = shimmerPalette(sheet);
  const reduce = window.matchMedia(REDUCED_MOTION_QUERY);
  let ctx: CanvasRenderingContext2D | null = null;
  let image: ImageData | null = null;
  let out: Uint32Array | null = null;
  let width = 0;
  let raf = 0;
  let last = 0;
  let visible = true;

  const size = () => {
    const next = canvas.clientWidth < 720 ? 180 : 320;
    if (next === width) return;
    width = next;
    canvas.width = width;
    canvas.height = OUT_H;
    ctx = canvas.getContext('2d');
    image = ctx?.createImageData(width, OUT_H) ?? null;
    out = image ? new Uint32Array(image.data.buffer) : null;
  };

  const frame = (now: number) => {
    if (!ctx || !image || !out) return;
    const t = (now / CYCLE_MS) % 1;
    const kx = SOURCE_W / width;
    const ky = SOURCE_H / OUT_H;
    const sway = 14 * wave(t);
    let p = 0;
    for (let y = 0; y < OUT_H; y++) {
      const ra = 10 * wave(y * 0.006 + t);
      const rb = y * 0.009;
      const rc = y * 0.008;
      for (let x = 0; x < width; x++) {
        const dx = ra + 6 * wave(x * 0.004 + rb - 2 * t) + sway;
        const dy = 7 * wave(x * 0.005 - t + 0.25) + 5 * wave(x * 0.003 - rc + 3 * t);
        const sx = reflect((x * kx + dx) | 0, SOURCE_W);
        const sy = reflect((y * ky + dy) | 0, SOURCE_H);
        out[p++] = palette[sy * SOURCE_W + sx];
      }
    }
    ctx.putImageData(image, 0, 0);
  };

  const moving = () => !reduce.matches && visible && !document.hidden;
  const loop = (now: number) => {
    raf = 0;
    if (now - last > FRAME_MS) {
      last = now;
      frame(now);
    }
    if (moving()) raf = requestAnimationFrame(loop);
  };
  const start = () => {
    if (!raf && moving()) raf = requestAnimationFrame(loop);
  };
  const stop = () => {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
  };

  size();
  frame(performance.now());
  start();

  const onVisibility = () => (document.hidden ? stop() : start());
  const onMotion = () => (reduce.matches ? stop() : start());
  let resizeTimer = 0;
  const onResize = () => {
    window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(() => {
      size();
      frame(performance.now());
    }, 150);
  };
  const seen = new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    if (visible) start();
    else stop();
  });
  seen.observe(canvas);
  document.addEventListener('visibilitychange', onVisibility);
  reduce.addEventListener('change', onMotion);
  window.addEventListener('resize', onResize);

  return () => {
    stop();
    window.clearTimeout(resizeTimer);
    seen.disconnect();
    document.removeEventListener('visibilitychange', onVisibility);
    reduce.removeEventListener('change', onMotion);
    window.removeEventListener('resize', onResize);
  };
}

/**
 * A faint band of floating ink behind the hero: one marbled sheet, mapped to near-black greens and slowly warped. It
 * redraws only while on screen and the tab is visible, and holds still under prefers-reduced-motion. Decorative.
 */
const InkBand: React.FC<{ className?: string }> = ({ className }) => {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    let cancelled = false;
    let stop = () => {};
    void requestSheet(HERO_INK.seed, HERO_INK.monthReturn).then((sheet) => {
      if (!cancelled) stop = run(canvas, sheet);
    });
    return () => {
      cancelled = true;
      stop();
    };
  }, []);

  return (
    <canvas
      ref={ref}
      className={className}
      aria-hidden="true"
    />
  );
};

export default InkBand;
