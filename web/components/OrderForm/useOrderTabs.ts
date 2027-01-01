'use client';

import { useEffect, useRef, useState } from 'react';

/** The Pro menu of the order tabs: open or shut, closed by Esc or a click outside it. */
export function useOrderTabs() {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent | KeyboardEvent) => {
      if (event instanceof KeyboardEvent ? event.key === 'Escape' : !wrap.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', close);
    };
  }, [open]);

  return {
    wrap,
    open,
    toggle: () => setOpen((value) => !value),
    close: () => setOpen(false),
  };
}
