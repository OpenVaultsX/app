'use client';

import { useEffect, useRef, useState } from 'react';

import { CHAPTERS, EDGES, type EdgeId, type NodeId } from './mapData';

/** The arrows a chapter lights, and the boxes at their ends; everything else dims. */
export function litBy(chapter: number) {
  const lit = new Set<EdgeId>(CHAPTERS[chapter].edges);
  const litNodes = new Set<NodeId>(EDGES.filter((edge) => lit.has(edge.id)).flatMap((edge) => [edge.from, edge.to]));
  return { lit, litNodes };
}

/**
 * The map's scroll story: the chapter in the middle of the screen, whether the map has drawn itself (the first time it
 * comes into view) and whether that first draw has finished.
 */
export function useMapStory() {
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

  return { rootRef, active, drawn, settled, ...litBy(active) };
}
