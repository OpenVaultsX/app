import React from 'react';

/** A tick drawn in the middle of its box; the "✓" of a font sits where that font puts it. Takes the text's colour. */
const CheckIcon: React.FC<{ size?: number; className?: string }> = ({ size = 12, className }) => (
  <svg
    className={className}
    width={size}
    height={size}
    viewBox="0 0 12 12"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
    focusable="false"
  >
    <path d="M2.5 6.4 4.8 8.7 9.5 3.6" />
  </svg>
);

export default CheckIcon;
