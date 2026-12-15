'use client';

import React, { useEffect, useRef, useState } from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import styles from './MapStory.module.scss';

// Drawn in a 1000 × 560 box; nodes are HTML laid over the SVG at the same proportions, so text stays real text.
const W = 1000;
const H = 560;

type NodeId = 'you' | 'leader' | 'factory' | 'vault' | 'core' | 'router' | 'accFactory' | 'account' | 'hlVault';
type EdgeId =
  | 'deposit'
  | 'payout'
  | 'clones'
  | 'orders'
  | 'value'
  | 'strict'
  | 'apiKey'
  | 'creationFee'
  | 'feeShares'
  | 'perUser'
  | 'depositFee'
  | 'deposits';

type MapNode = { id: NodeId; name: string; x: number; y: number; w: number; h: number; side: 'evm' | 'core' | 'actor' };

const NODES: MapNode[] = [
  { id: 'you', name: '', x: 140, y: 40, w: 140, h: 40, side: 'actor' },
  { id: 'leader', name: '', x: 860, y: 40, w: 140, h: 40, side: 'actor' },
  { id: 'factory', name: 'VaultFactory', x: 140, y: 170, w: 210, h: 96, side: 'evm' },
  { id: 'vault', name: 'OpenVault', x: 500, y: 170, w: 210, h: 96, side: 'evm' },
  { id: 'core', name: 'HyperCore', x: 860, y: 170, w: 210, h: 96, side: 'core' },
  { id: 'router', name: 'FeeRouter', x: 500, y: 335, w: 210, h: 96, side: 'evm' },
  { id: 'accFactory', name: 'VaultAccountFactory', x: 140, y: 495, w: 210, h: 96, side: 'evm' },
  { id: 'account', name: 'VaultAccount', x: 500, y: 495, w: 210, h: 96, side: 'evm' },
  { id: 'hlVault', name: 'Hyperliquid vault', x: 860, y: 495, w: 210, h: 96, side: 'core' },
];

type Edge = {
  id: EdgeId;
  from: NodeId;
  to: NodeId;
  points: [number, number][];
  label: [number, number, 'start' | 'middle' | 'end'];
};

const EDGES: Edge[] = [
  {
    id: 'deposit',
    from: 'you',
    to: 'vault',
    points: [
      [210, 32],
      [480, 32],
      [480, 118],
    ],
    label: [345, 22, 'middle'],
  },
  {
    id: 'payout',
    from: 'vault',
    to: 'you',
    points: [
      [460, 122],
      [460, 52],
      [214, 52],
    ],
    label: [345, 72, 'middle'],
  },
  {
    id: 'clones',
    from: 'factory',
    to: 'vault',
    points: [
      [245, 170],
      [391, 170],
    ],
    label: [318, 160, 'middle'],
  },
  {
    id: 'orders',
    from: 'vault',
    to: 'core',
    points: [
      [605, 158],
      [751, 158],
    ],
    label: [678, 148, 'middle'],
  },
  {
    id: 'value',
    from: 'core',
    to: 'vault',
    points: [
      [755, 184],
      [609, 184],
    ],
    label: [682, 206, 'middle'],
  },
  {
    id: 'strict',
    from: 'leader',
    to: 'vault',
    points: [
      [790, 40],
      [520, 40],
      [520, 118],
    ],
    label: [655, 60, 'middle'],
  },
  {
    id: 'apiKey',
    from: 'leader',
    to: 'core',
    points: [
      [860, 60],
      [860, 118],
    ],
    label: [850, 95, 'end'],
  },
  {
    id: 'creationFee',
    from: 'factory',
    to: 'router',
    points: [
      [140, 218],
      [140, 335],
      [391, 335],
    ],
    label: [150, 300, 'start'],
  },
  {
    id: 'feeShares',
    from: 'vault',
    to: 'router',
    points: [
      [500, 218],
      [500, 283],
    ],
    label: [510, 256, 'start'],
  },
  {
    id: 'perUser',
    from: 'accFactory',
    to: 'account',
    points: [
      [245, 495],
      [391, 495],
    ],
    label: [318, 485, 'middle'],
  },
  {
    id: 'depositFee',
    from: 'account',
    to: 'router',
    points: [
      [500, 447],
      [500, 387],
    ],
    label: [510, 422, 'start'],
  },
  {
    id: 'deposits',
    from: 'account',
    to: 'hlVault',
    points: [
      [605, 495],
      [751, 495],
    ],
    label: [678, 485, 'middle'],
  },
];

/** What each chapter lights up; everything else dims. */
const CHAPTERS: { id: string; edges: EdgeId[] }[] = [
  { id: 'overview', edges: EDGES.map((edge) => edge.id) },
  { id: 'create', edges: ['clones', 'creationFee'] },
  { id: 'deposit', edges: ['deposit', 'value', 'orders'] },
  { id: 'trade', edges: ['strict', 'apiKey', 'orders'] },
  { id: 'withdraw', edges: ['value', 'payout'] },
  { id: 'fees', edges: ['creationFee', 'feeShares', 'depositFee'] },
  { id: 'hl', edges: ['perUser', 'deposits', 'depositFee'] },
];

const pathOf = (points: [number, number][]) => `M${points.map(([x, y]) => `${x},${y}`).join(' L')}`;

/** A chevron at the end of the edge's last segment. */
function head(points: [number, number][]): string {
  const [x1, y1] = points[points.length - 2];
  const [x2, y2] = points[points.length - 1];
  const a = Math.atan2(y2 - y1, x2 - x1);
  const s = 9;
  const p = (da: number) => `${x2 - s * Math.cos(a + da)},${y2 - s * Math.sin(a + da)}`;
  return `M${p(0.5)} L${x2},${y2} L${p(-0.5)}`;
}

/**
 * The contract map, pinned while chapters scroll past it: each chapter lights the arrows it talks about and sends
 * sparks along them. The map draws itself the first time it comes into view.
 */
const MapStory: React.FC = () => {
  const t = useTranslations('HowItWorks');
  const rootRef = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(0);
  const [drawn, setDrawn] = useState(false);
  // True once the first draw has finished; until then sparks wait for the lines to reach them.
  const [settled, setSettled] = useState(false);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const chapters = [...root.querySelectorAll<HTMLElement>('[data-chapter]')];
    const pick = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) setActive(Number((entry.target as HTMLElement).dataset.chapter));
        }
      },
      { rootMargin: '-45% 0px -45% 0px' },
    );
    chapters.forEach((chapter) => pick.observe(chapter));
    const draw = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) return;
        setDrawn(true);
        setTimeout(() => setSettled(true), 1800);
        draw.disconnect();
      },
      { threshold: 0.4 },
    );
    // The story is several screens tall, so watch the pinned map rather than the whole block.
    draw.observe(root.firstElementChild ?? root);
    return () => {
      pick.disconnect();
      draw.disconnect();
    };
  }, []);

  const lit = new Set<EdgeId>(CHAPTERS[active].edges);
  const litNodes = new Set<NodeId>(EDGES.filter((edge) => lit.has(edge.id)).flatMap((edge) => [edge.from, edge.to]));
  const nodeName = (node: MapNode) => node.name || t(`node.${node.id}`);

  return (
    <div
      ref={rootRef}
      className={clsx(styles.story, drawn && styles.drawn, settled && styles.settled)}
    >
      <div className={styles.stage}>
        <div className={styles.frame}>
          <div
            className={styles.canvas}
            style={{ aspectRatio: `${W} / ${H}` }}
          >
            <svg
              className={styles.wires}
              viewBox={`0 0 ${W} ${H}`}
              aria-hidden="true"
            >
              <line
                className={styles.boundary}
                x1={700}
                y1={84}
                x2={700}
                y2={H - 4}
              />
              {EDGES.map((edge, i) => {
                const d = pathOf(edge.points);
                const on = lit.has(edge.id);
                return (
                  <g
                    key={edge.id}
                    className={clsx(styles.edge, on && styles.on)}
                    style={{ '--i': i } as React.CSSProperties}
                  >
                    <path
                      className={styles.line}
                      d={d}
                      pathLength={1}
                    />
                    <path
                      className={styles.head}
                      d={head(edge.points)}
                    />
                    <text
                      className={styles.edgeLabel}
                      x={edge.label[0]}
                      y={edge.label[1]}
                      textAnchor={edge.label[2]}
                    >
                      {t(`edge.${edge.id}`)}
                    </text>
                    {/* Keyed by chapter so sparks restart from the source each time a chapter lights them. */}
                    {on && drawn
                      ? [0, 0.6].map((delay) => (
                          <circle
                            key={`${active}-${delay}`}
                            className={styles.spark}
                            r={4}
                          >
                            <animateMotion
                              dur="1.8s"
                              begin={`${delay}s`}
                              repeatCount="indefinite"
                              path={d}
                              fill="freeze"
                            />
                          </circle>
                        ))
                      : null}
                  </g>
                );
              })}
            </svg>
            <span className={clsx(styles.zone, styles.zoneEvm)}>HyperEVM</span>
            <span className={clsx(styles.zone, styles.zoneCore)}>HyperCore</span>
            {NODES.map((node, i) => (
              <div
                key={node.id}
                className={clsx(styles.node, styles[node.side], litNodes.has(node.id) && styles.on)}
                style={
                  {
                    left: `${((node.x - node.w / 2) / W) * 100}%`,
                    top: `${((node.y - node.h / 2) / H) * 100}%`,
                    width: `${(node.w / W) * 100}%`,
                    height: `${(node.h / H) * 100}%`,
                    '--i': i,
                  } as React.CSSProperties
                }
              >
                <strong>{nodeName(node)}</strong>
                {node.side === 'actor' ? null : <span>{t(`node.${node.id}`)}</span>}
              </div>
            ))}
          </div>
          <ol
            className={styles.progress}
            aria-hidden="true"
          >
            {CHAPTERS.map((chapter, i) => (
              <li
                key={chapter.id}
                className={clsx(i === active && styles.current)}
              />
            ))}
          </ol>
        </div>
      </div>

      <div className={styles.chapters}>
        {CHAPTERS.map((chapter, i) => (
          <section
            key={chapter.id}
            data-chapter={i}
            className={clsx(styles.chapter, i === active && styles.current)}
          >
            <span className={styles.index}>
              {String(i + 1).padStart(2, '0')} / {String(CHAPTERS.length).padStart(2, '0')}
            </span>
            <h3>{t(`story.${chapter.id}.title`)}</h3>
            <p>{t(`story.${chapter.id}.body`)}</p>
            {/* Phones get no pinned map: the arrows of each chapter are spelled out instead. */}
            <ul className={styles.routes}>
              {EDGES.filter((edge) => chapter.edges.includes(edge.id)).map((edge) => (
                <li key={edge.id}>
                  {nodeName(NODES.find((n) => n.id === edge.from)!)} <b>→</b>{' '}
                  {nodeName(NODES.find((n) => n.id === edge.to)!)} <em>{t(`edge.${edge.id}`)}</em>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
};

export default MapStory;
