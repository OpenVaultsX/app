'use client';

import { useEffect, useRef, useState } from 'react';

/**
 * A value that moves at most once per `ms`: the newest value arrives when the period is up (trailing), so the figures
 * the order ticket checks against (mid, re-marked margin) do not re-run on every stream tick while the leader types.
 */
export function useSteady<T>(value: T, ms: number): T {
  const [steady, setSteady] = useState(value);
  const movedAt = useRef(0);

  useEffect(() => {
    if (Object.is(value, steady)) return;
    const wait = movedAt.current + ms - Date.now();
    const move = () => {
      movedAt.current = Date.now();
      setSteady(value);
    };
    if (wait <= 0) {
      move();
      return;
    }
    const id = setTimeout(move, wait);
    return () => clearTimeout(id);
  }, [value, ms, steady]);

  return steady;
}
