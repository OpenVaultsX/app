'use client';

import React, { useEffect, useRef, useState } from 'react';

import { prefersReducedMotion } from '@/lib/utils/motion';
import { swipeMove, type DeckMove } from '@/lib/vaults/deck';
import type { VaultStats } from '@/lib/vaults/stats';

const FLY_MS = 220;

const FLY_TO: Record<DeckMove, string> = {
  skip: 'translate(-140%, 0) rotate(-18deg)',
  save: 'translate(140%, 0) rotate(18deg)',
  back: 'translate(0, -140%)',
};

/** How visible a stamp is, 0 to 1, for a drag of (dx, dy) or a card flying off with `flying`. */
export function stampOpacity(kind: DeckMove, dx: number, dy: number, flying: DeckMove | null): number {
  const up = -dy > Math.abs(dx) && -dy > 20;
  const stamp =
    flying === kind ? 1 : kind === 'back' ? (up ? -dy / 120 : 0) : up ? 0 : (kind === 'skip' ? -dx : dx) / 110;
  return Math.max(0, Math.min(1, stamp));
}

/** The swipe deck's state: the drag of the front card, the move it flies off with, whether it shows its back. */
export function useDeck({
  cards,
  isOwn,
  onMove,
  onUndo,
}: {
  cards: VaultStats[];
  isOwn: (vault: VaultStats) => boolean;
  onMove: (vault: VaultStats, move: DeckMove) => void;
  onUndo?: () => void;
}) {
  const [drag, setDrag] = useState<{ x: number; y: number } | null>(null);
  const [flying, setFlying] = useState<DeckMove | null>(null);
  const [flipped, setFlipped] = useState(false);
  const start = useRef<{ x: number; y: number; t: number } | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const front = cards[0];

  const go = (move: DeckMove) => {
    if (!front || flying) return;
    const reduced = prefersReducedMotion();
    if (reduced) {
      setFlipped(false);
      return onMove(front, move);
    }
    setFlying(move);
    setTimeout(() => {
      setFlying(null);
      setDrag(null);
      setFlipped(false);
      onMove(front, move);
    }, FLY_MS);
  };

  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
      if (event.key === 'ArrowLeft') go('skip');
      else if (event.key === 'ArrowRight') go('save');
      else if (event.key === 'ArrowUp' || event.key === 'Enter') go('back');
      else if (event.key === ' ') setFlipped((f) => !f);
      else if (event.key.toLowerCase() === 'z') onUndo?.();
      else return;
      event.preventDefault();
    };
    el.addEventListener('keydown', onKey);
    return () => el.removeEventListener('keydown', onKey);
  });

  const dx = drag?.x ?? 0;
  const dy = drag?.y ?? 0;

  return {
    root,
    front,
    own: front ? isOwn(front) : false,
    dragging: drag !== null,
    flipped,
    /** The front card's transform: following the finger, or flying off. */
    frontTransform: flying ? FLY_TO[flying] : `translate(${dx}px, ${dy}px) rotate(${dx / 18}deg)`,
    stamp: (kind: DeckMove) => stampOpacity(kind, dx, dy, flying),
    go,
    flip: () => setFlipped((f) => !f),
    /** The front card's pointer handlers: a drag swipes, a tap flips. */
    pointer: {
      onPointerDown: (event: React.PointerEvent<HTMLElement>) => {
        if ((event.target as HTMLElement).closest('a,button')) return;
        start.current = { x: event.clientX, y: event.clientY, t: performance.now() };
        event.currentTarget.setPointerCapture(event.pointerId);
      },
      onPointerMove: (event: React.PointerEvent<HTMLElement>) => {
        if (!start.current) return;
        setDrag({ x: event.clientX - start.current.x, y: event.clientY - start.current.y });
      },
      onPointerUp: () => {
        const s = start.current;
        start.current = null;
        if (!s) return;
        const move = swipeMove(dx, dy, performance.now() - s.t);
        if (move) go(move);
        else {
          if (Math.abs(dx) < 6 && Math.abs(dy) < 6) setFlipped((f) => !f);
          setDrag(null);
        }
      },
      onPointerCancel: () => {
        start.current = null;
        setDrag(null);
      },
    },
  };
}
