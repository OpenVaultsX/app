import React from 'react';

/** A small "opens elsewhere" mark for links that leave the site. Takes the current text colour. */
const ExternalIcon: React.FC<{ size?: number; className?: string }> = ({ size = 12, className }) => (
  <svg
    className={className}
    width={size}
    height={size}
    viewBox="0 0 12 12"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.3"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
    focusable="false"
  >
    <path d="M5 2.5H2.5v7h7V7M7 2h3v3M10 2 5.5 6.5" />
  </svg>
);

export default ExternalIcon;
