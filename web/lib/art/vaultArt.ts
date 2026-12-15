/**
 * Generative background for a vault card, drawn with CSS only (see components/VaultArt): a slowly turning blurred
 * conic "smoke" under drifting radial "lava" blobs, over a static grain. The vault's address seeds the geometry
 * (stable per vault); its 30-day return picks a five-colour palette: embers for losses, graphite and steel around
 * flat, emerald to pale gold for gains, more saturated the further from zero (saturating at ±30%).
 */

/** mulberry32 seeded from the address, so the same vault always draws the same picture. */
export function seededRandom(address: string): () => number {
  let seed = 0;
  for (let i = 2; i < address.length; i++) seed = (Math.imul(seed, 31) + address.charCodeAt(i)) | 0;
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Hsl = [number, number, number];

/** Five stops from deep to hot. */
const GAIN: Hsl[] = [
  [168, 70, 8],
  [160, 80, 22],
  [152, 72, 40],
  [140, 70, 58],
  [48, 95, 72],
];
const LOSS: Hsl[] = [
  [350, 70, 8],
  [345, 78, 24],
  [352, 80, 44],
  [12, 92, 54],
  [32, 98, 66],
];
const FLAT: Hsl[] = [
  [222, 30, 9],
  [220, 22, 20],
  [215, 20, 34],
  [210, 22, 52],
  [205, 30, 72],
];

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const css = ([h, s, l]: Hsl) => `hsl(${h.toFixed(0)} ${s.toFixed(0)}% ${l.toFixed(0)}%)`;

export type LavaBlob = {
  /** Centre, % of the card. */
  x: number;
  y: number;
  /** Diameter, % of the card width. */
  size: number;
  core: string;
  edge: string;
  /** Loop the blob travels, % of its own size. */
  path: [number, number][];
  duration: number;
};

export type VaultArtSpec = {
  palette: string[];
  /** Smoke layer: conic gradient centre (%) and start angle (deg), turn period (s) and direction. */
  smoke: { x: number; y: number; from: number; duration: number; reverse: boolean };
  /** Second smoke turning the other way about another centre: where the two overlap, the colour flows. */
  undertow: { x: number; y: number; from: number; duration: number };
  blobs: LavaBlob[];
  grainSeed: number;
  /** 0..1: how far the return is from flat. */
  intensity: number;
};

export const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export function vaultArt(address: string, monthReturn: number | null): VaultArtSpec {
  const random = seededRandom(address.toLowerCase());
  const change = monthReturn ?? 0;
  const intensity = monthReturn === null ? 0 : clamp(Math.abs(change) / 0.3, 0, 1);
  const target = change >= 0 ? GAIN : LOSS;
  // The hue is always the target's (no detour through purple); near flat the colours are muted towards graphite,
  // far from flat they burn. With no history at all, plain steel.
  const t = 0.3 + 0.7 * intensity;
  const hueShift = (random() - 0.5) * 16;
  const stops: Hsl[] =
    monthReturn === null
      ? FLAT
      : FLAT.map((flat, i) => [
          (target[i][0] + hueShift + 360) % 360,
          mix(flat[1], target[i][1], t),
          mix(flat[2], target[i][2], 0.55 + 0.45 * t),
        ]);
  const palette = stops.map(css);

  // Few and huge: masses of colour that cover the card, not spots on it.
  const blobs: LavaBlob[] = Array.from({ length: 3 }, (_, i) => {
    const hot = i === 0;
    return {
      x: 10 + random() * 80,
      y: 10 + random() * 80,
      size: 110 + random() * 60,
      core: css(stops[hot ? 4 : 3]),
      edge: css(stops[hot ? 2 : 1]),
      path: Array.from({ length: 3 }, () => [(random() - 0.5) * 50, (random() - 0.5) * 50] as [number, number]),
      duration: 9 + random() * 6,
    };
  });

  return {
    palette,
    smoke: {
      x: 25 + random() * 50,
      y: 25 + random() * 50,
      from: random() * 360,
      duration: 14 + random() * 8,
      reverse: random() < 0.5,
    },
    undertow: {
      x: 20 + random() * 60,
      y: 20 + random() * 60,
      from: random() * 360,
      duration: 10 + random() * 6,
    },
    blobs,
    grainSeed: Math.floor(random() * 1000),
    intensity,
  };
}
