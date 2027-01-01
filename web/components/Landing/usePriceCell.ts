'use client';

import { useEffect, useRef, useState } from 'react';

/** Which way a share price last moved, for a moment after a new read moves it; null once the flash has played. */
export function usePriceCell(price: number | null) {
  const previous = useRef(price);
  const [flash, setFlash] = useState<'up' | 'down' | null>(null);

  useEffect(() => {
    const before = previous.current;
    previous.current = price;
    if (before !== null && price !== null && price !== before) setFlash(price > before ? 'up' : 'down');
  }, [price]);

  return { flash, played: () => setFlash(null) };
}
