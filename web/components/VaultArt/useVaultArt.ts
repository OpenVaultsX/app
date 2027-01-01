import { useEffect, useId, useMemo, useRef, useState } from 'react';

import { DEFAULT_TONES, type InkTones } from '@/lib/art/inkArt';
import { vaultArt } from '@/lib/art/vaultArt';
import { useTheme } from '@/lib/theme';

/** The look picked in the settings menu and the theme's paper and indigo for the ink. */
export function useVaultArt() {
  const { art, theme } = useTheme();
  const [tones, setTones] = useState<InkTones>(DEFAULT_TONES);
  // The theme's colours, read once html[data-theme] holds the new palette (it is set before the state).
  useEffect(() => {
    const css = getComputedStyle(document.documentElement);
    const paper = css.getPropertyValue('--color-bg').trim();
    const indigo = css.getPropertyValue('--color-text').trim();
    if (paper && indigo) setTones({ paper, indigo });
  }, [theme]);
  return { ink: art === 'ink' || art === 'inkSoft', tones };
}

/** The lava art of one vault, and whether its animated layers run (only near the screen). */
export function useLavaArt(address: string, monthReturn: number | null) {
  const id = useId().replace(/[^a-zA-Z0-9]/g, '');
  const art = useMemo(() => vaultArt(address, monthReturn), [address, monthReturn]);
  const root = useRef<HTMLDivElement>(null);
  const [live, setLive] = useState(false);

  // Only cards on or near the screen run the animated layers; the rest show a still gradient of the same colours,
  // so a long list does not exhaust GPU memory (which left some cards blank after scrolling).
  // Turned on near the screen, off only once far away: scrolling back and forth does not rebuild the layers.
  useEffect(() => {
    const node = root.current;
    if (!node) return;
    const near = new IntersectionObserver(([entry]) => entry.isIntersecting && setLive(true), { rootMargin: '300px' });
    const far = new IntersectionObserver(([entry]) => !entry.isIntersecting && setLive(false), {
      rootMargin: '1400px',
    });
    near.observe(node);
    far.observe(node);
    return () => {
      near.disconnect();
      far.disconnect();
    };
  }, []);

  return { id, art, root, live };
}
