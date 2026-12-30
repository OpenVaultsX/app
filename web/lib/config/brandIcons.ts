export const DEFAULT_ICON = 'mark-neon';

/** Marks drawn in their own colours (SVG): shown as they are, not recoloured to the palette's accent. */
export const FULL_COLOUR_ICONS: readonly string[] = ['mark-neon', 'mark-bold', 'mark-phosphor', 'mark-d-green-gold'];

export const iconUrl = (id: string) =>
  `${process.env.NEXT_PUBLIC_BASE_PATH ?? ''}/brand/icons/${id}.${FULL_COLOUR_ICONS.includes(id) ? 'svg' : 'png'}`;

/** Marks drawn as a light glyph on an opaque dark tile: tinted by brightness rather than by transparency. */
export const TILE_ICONS: readonly string[] = ['v3-tile-ov-1', 'v3-tile-ov-2', 'v6-tile-iris-1', 'v6-tile-iris-2'];
