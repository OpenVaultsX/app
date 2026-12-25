'use client';

import React, { useEffect, useRef } from 'react';

import { prefersReducedMotion } from '@/lib/utils/motion';

type Props = {
  className?: string;
  children: React.ReactNode;
};

/**
 * Plays its children's entrance once, when a quarter of it scrolls into view: sets `data-on`, which the styles
 * animate from. The server renders `data-reveal` so nothing flashes before hydration; reduced motion shows it at once.
 */
const Reveal: React.FC<Props> = ({ className, children }) => {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (prefersReducedMotion() || !('IntersectionObserver' in window)) {
      el.dataset.on = '';
      return;
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) return;
        el.dataset.on = '';
        observer.disconnect();
      },
      { threshold: 0.25 },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  return (
    <div
      ref={ref}
      className={className}
      data-reveal=""
    >
      {children}
    </div>
  );
};

export default Reveal;
