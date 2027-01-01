import React from 'react';

import InkArt from './InkArt';
import { useLavaArt, useVaultArt } from './useVaultArt';

import styles from './VaultArt.module.scss';

type Props = { address: string; monthReturn: number | null };

/**
 * The lava look of a vault's generative background, CSS only: a blurred conic gradient turning slowly ("smoke") under radial blobs
 * drifting on loops and blended with "screen" ("lava"), plus a static grain. Only transforms animate, so the
 * browser composites the layers on the GPU and never re-runs the blur. Stops under prefers-reduced-motion.
 */
const LavaArt: React.FC<Props> = ({ address, monthReturn }) => {
  const { id, art, root, live } = useLavaArt(address, monthReturn);
  const [p0, p1, p2, p3, p4] = art.palette;

  const still = `radial-gradient(120% 90% at ${art.smoke.x}% ${art.smoke.y}%, ${p2} 0%, ${p1} 45%, ${p0} 100%)`;

  if (!live) {
    return (
      <div
        ref={root}
        className={styles.art}
        style={{ background: still }}
        aria-hidden="true"
      />
    );
  }

  return (
    <div
      ref={root}
      className={styles.art}
      style={{ background: still }}
      aria-hidden="true"
    >
      <div className={styles.live}>
        <span
          className={styles.smoke}
          style={
            {
              background: `conic-gradient(from ${art.smoke.from}deg at ${art.smoke.x}% ${art.smoke.y}%, ${p0}, ${p1}, ${p2}, ${p0}, ${p3}, ${p1}, ${p0})`,
              animationDuration: `${art.smoke.duration}s`,
              animationDirection: art.smoke.reverse ? 'reverse' : 'normal',
            } as React.CSSProperties
          }
        />
        <span
          className={styles.undertow}
          style={
            {
              background: `conic-gradient(from ${art.undertow.from}deg at ${art.undertow.x}% ${art.undertow.y}%, transparent, ${p3}, transparent, ${p2}, transparent, ${p4}, transparent)`,
              animationDuration: `${art.undertow.duration}s, ${art.undertow.duration * 0.6}s`,
              animationDirection: art.smoke.reverse ? 'normal, alternate' : 'reverse, alternate',
            } as React.CSSProperties
          }
        />
        {art.blobs.map((blob, i) => (
          <span
            key={i}
            className={styles.blob}
            style={
              {
                left: `${blob.x}%`,
                top: `${blob.y}%`,
                width: `${blob.size}%`,
                background: `radial-gradient(circle at 50% 50%, ${blob.core} 0%, ${blob.edge} 40%, transparent 70%)`,
                animationDuration: `${blob.duration}s`,
                animationDelay: `${-blob.duration * (i / art.blobs.length)}s`,
                '--x1': `${blob.path[0][0]}%`,
                '--y1': `${blob.path[0][1]}%`,
                '--x2': `${blob.path[1][0]}%`,
                '--y2': `${blob.path[1][1]}%`,
                '--x3': `${blob.path[2][0]}%`,
                '--y3': `${blob.path[2][1]}%`,
              } as React.CSSProperties
            }
          />
        ))}
        <span className={styles.sheen} />
      </div>
      <svg
        className={styles.grain}
        preserveAspectRatio="none"
      >
        <filter id={`grain-${id}`}>
          <feTurbulence
            type="fractalNoise"
            baseFrequency="0.85"
            numOctaves="2"
            seed={art.grainSeed}
            stitchTiles="stitch"
          />
          <feColorMatrix
            type="saturate"
            values="0"
          />
        </filter>
        <rect
          width="100%"
          height="100%"
          filter={`url(#grain-${id})`}
        />
      </svg>
    </div>
  );
};

/** A vault's generative background in the look picked in the settings menu (html[data-art]): lava or floating ink, sharp or soft. */
const VaultArt: React.FC<Props> = (props) => {
  const { ink, tones } = useVaultArt();
  return ink ? (
    <InkArt
      {...props}
      tones={tones}
    />
  ) : (
    <LavaArt {...props} />
  );
};

export default VaultArt;
