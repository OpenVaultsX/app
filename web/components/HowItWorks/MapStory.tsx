'use client';

import React from 'react';
import clsx from 'clsx';
import { useTranslations } from 'next-intl';

import { CHAPTERS, EDGES, H, head, NODES, pathOf, W, type MapNode } from './mapData';
import styles from './MapStory.module.scss';
import { useMapStory } from './useMapStory';

/**
 * The contract map, pinned while chapters scroll past it: each chapter lights the arrows it talks about and sends
 * sparks along them. The map draws itself the first time it comes into view.
 */
const MapStory: React.FC = () => {
  const t = useTranslations('HowItWorks');
  const { rootRef, active, drawn, settled, lit, litNodes } = useMapStory();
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
