import React from 'react';

import type { InkTones } from '@/lib/art/inkArt';

import { useInkArt } from './useInkArt';

import styles from './VaultArt.module.scss';

type Props = { address: string; monthReturn: number | null; tones: InkTones };

/**
 * The "floating ink" look of a vault's art (lib/art/inkArt.ts) on a canvas. A card coming near the screen asks the
 * workers for its settled sheet (lib/art/inkSheets.ts) and fades it in once it lands; it never marbles before the
 * visitor's eyes. Then the water keeps turning slowly, redrawn at FLOW_FPS only while the card is on screen and the tab
 * is visible; under prefers-reduced-motion the sheet stays still. The return is rounded (inkReturn), so a small move of
 * the figure keeps the sheet. Far from the screen the canvas is dropped (the paper colour stays) and the sheet comes
 * back from the cache when the card does.
 */
const InkArt: React.FC<Props> = ({ address, monthReturn, tones }) => {
  const { root, canvasRef, live } = useInkArt(address, monthReturn, tones);

  return (
    <div
      ref={root}
      className={styles.art}
      style={{ background: tones.paper }}
      aria-hidden="true"
    >
      {live ? (
        <canvas
          ref={canvasRef}
          className={styles.ink}
        />
      ) : null}
    </div>
  );
};

export default InkArt;
